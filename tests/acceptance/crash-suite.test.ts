import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChatRegistry } from "@factory/chat";
import { SandboxId } from "@factory/core";
import { appendTurnLines, listJobEvents } from "@factory/db";
import { DriverHost } from "@factory/driver/host";
import { SqliteTaskQueue } from "@factory/queue";
import { claimJob, DashboardSourceAdapter, SourceRegistry } from "@factory/sources";
import {
  createTempDatabase,
  FakeGitHubAdapter,
  FakeTeamsAdapter,
  LocalSandboxProvider,
  writeFakeAcpAgent,
} from "@factory/testing";
import { handleAdvanceJob, handleOpenPr, handleRunChecks, handleRunTurn } from "../../apps/worker/src/tasks/pipeline.js";
import { describe, expect, it } from "vitest";

function initRepo(repoDir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "ci@example.com"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "CI"], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, "app.ts"), "export const v = 1;\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: repoDir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, "app.ts"), "export const v = 2;\n", "utf8");
}

describe("acceptance: crash suite", () => {
  it("reattaches mid-turn after worker abort with zero lost or duplicate events", async () => {
    const tmpDb = createTempDatabase("acc-crash-");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-crash-sb-"));
    const sandboxes = new LocalSandboxProvider(tmpDir);
    const fakeAcp = writeFakeAcpAgent(path.join(tmpDir, "agent"), "slow_stream");
    const sbId = SandboxId.parse("sb-crash-reattach");

    try {
      await sandboxes.create({ id: sbId, name: "reattach", role: "job", source: { kind: "base-image", image: "local" } });
      const paths = sandboxes.pathsFor(sbId);
      const host = new DriverHost(sandboxes, sbId, { paths, nodeBin: process.execPath });
      await host.install();
      await host.putInput({
        turnId: "turn_crash_1",
        jobId: "job_crash_1",
        jobKey: "CRASH-1",
        harness: "claude",
        model: null,
        prompt: "slow work",
        sessionId: null,
        commandOverride: { command: process.execPath, args: [fakeAcp] },
      });
      await host.start("turn_crash_1");

      // Simulate worker dying after capturing the first event.
      const abort = new AbortController();
      const firstBatch: string[] = [];
      try {
        await host.follow(
          "turn_crash_1",
          0,
          (line) => {
            firstBatch.push(line);
            if (firstBatch.length >= 2) abort.abort();
          },
          { signal: abort.signal, maxDurationMs: 5000 },
        );
      } catch {
        // Expected abort.
      }
      appendTurnLines(tmpDb.fdb, "turn_crash_1", firstBatch);
      const afterSeq = firstBatch.length;

      // Second worker reattaches from afterSeq and replays to completion.
      const secondBatch: string[] = [];
      await host.follow("turn_crash_1", afterSeq, (line) => secondBatch.push(line), { maxDurationMs: 8000 });
      appendTurnLines(tmpDb.fdb, "turn_crash_1", secondBatch);
      // Duplicate replay of firstBatch must be idempotently ignored.
      appendTurnLines(tmpDb.fdb, "turn_crash_1", firstBatch);

      const rows = tmpDb.fdb.sqlite
        .prepare("SELECT version, type FROM events WHERE stream = 'turn:turn_crash_1' ORDER BY version ASC")
        .all() as Array<{ version: number; type: string }>;
      expect(rows.length).toBeGreaterThanOrEqual(4);
      expect(rows.map((r) => r.version)).toEqual(rows.map((_, i) => i + 1));
      expect(rows.at(-1)?.type).toBe("turn.ended");
    } finally {
      sandboxes.cleanupAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDb.cleanup();
    }
  });

  it("produces zero duplicate PRs or merges across repeated advanceJob/openPr retries", async () => {
    const tmpDb = createTempDatabase("acc-idem-");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-idem-sb-"));
    const sandboxes = new LocalSandboxProvider(tmpDir);
    const gitHost = new FakeGitHubAdapter();
    const teams = new FakeTeamsAdapter();
    const fakeAcp = writeFakeAcpAgent(path.join(tmpDir, "agent"), "pr");
    const queue = new SqliteTaskQueue(tmpDb.fdb);
    const sources = new SourceRegistry().register(new DashboardSourceAdapter());
    const chat = new ChatRegistry().register(teams);

    const deps = {
      fdb: tmpDb.fdb,
      queue,
      sandboxes,
      gitHost,
      sources,
      chat,
      keyRing: { current: "k".repeat(64) },
      publicUrl: "http://factory.internal:3000",
      minDiskFreePct: 15,
      baseImageRef: "local",
      archiveAfterDays: 7,
      retentionDays: 90,
      driverHostFor: (id: SandboxId) => new DriverHost(sandboxes, id, { paths: sandboxes.pathsFor(id), nodeBin: process.execPath }),
      notifyWebEvents: () => {},
      turnCommandOverride: () => ({ command: process.execPath, args: [fakeAcp] }),
    };

    try {
      const claim = claimJob(
        tmpDb.fdb,
        { source: "dashboard", externalId: "idem-1", jobKey: "IDEM-1", repo: "acme/demo", title: "Idempotent PR", description: "Test", url: null },
        "operator:alice",
      );
      expect(claim.kind).toBe("claimed");
      if (claim.kind !== "claimed") return;

      const sbId = SandboxId.parse(`sb-${claim.jobId}-a1`);
      await sandboxes.create({ id: sbId, name: "pre", role: "job", source: { kind: "base-image", image: "local" } });
      initRepo(sandboxes.pathsFor(sbId).repoDir);

      const ctx = { runId: "r1", taskName: "advanceJob" as const, attempt: 1, signal: new AbortController().signal };
      await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });
      await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });
      const turn = tmpDb.fdb.sqlite.prepare("SELECT id FROM turns WHERE job_id = ?").get(claim.jobId) as { id: string };
      await handleRunTurn(deps, { ...ctx, taskName: "runTurn" }, { turnId: turn.id });

      await handleOpenPr(deps, { ...ctx, taskName: "openPr" }, { jobId: claim.jobId, attempt: 1, turnId: turn.id });
      await handleOpenPr(deps, { ...ctx, taskName: "openPr" }, { jobId: claim.jobId, attempt: 1, turnId: turn.id });
      expect(gitHost.prs.size).toBe(1);

      const prRow = tmpDb.fdb.sqlite.prepare("SELECT pr_head_sha FROM jobs WHERE id = ?").get(claim.jobId) as { pr_head_sha: string };
      await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });
      await handleRunChecks(deps, { ...ctx, taskName: "runChecks" }, { jobId: claim.jobId, attempt: 1, sha: prRow.pr_head_sha });
      await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });
      await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });
      expect(gitHost.merges).toHaveLength(1);
    } finally {
      sandboxes.cleanupAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDb.cleanup();
    }
  });

  it("handles agent crash (exit 137) cleanly without hanging", async () => {
    const tmpDb = createTempDatabase("acc-exit-");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-exit-sb-"));
    const sandboxes = new LocalSandboxProvider(tmpDir);
    const fakeAcp = writeFakeAcpAgent(path.join(tmpDir, "agent"), "crash");
    const deps = {
      fdb: tmpDb.fdb,
      queue: new SqliteTaskQueue(tmpDb.fdb),
      sandboxes,
      gitHost: new FakeGitHubAdapter(),
      sources: new SourceRegistry().register(new DashboardSourceAdapter()),
      chat: new ChatRegistry().register(new FakeTeamsAdapter()),
      keyRing: { current: "k".repeat(64) },
      publicUrl: "http://factory.internal:3000",
      minDiskFreePct: 15,
      baseImageRef: "local",
      archiveAfterDays: 7,
      retentionDays: 90,
      driverHostFor: (id: SandboxId) => new DriverHost(sandboxes, id, { paths: sandboxes.pathsFor(id), nodeBin: process.execPath }),
      notifyWebEvents: () => {},
      turnCommandOverride: () => ({ command: process.execPath, args: [fakeAcp] }),
    };

    try {
      const claim = claimJob(
        tmpDb.fdb,
        { source: "dashboard", externalId: "crash-1", jobKey: "CRSH-1", repo: "acme/demo", title: "Crash test", description: "Should fail cleanly", url: null },
        "operator:alice",
      );
      if (claim.kind !== "claimed") return;
      const ctx = { runId: "r1", taskName: "advanceJob" as const, attempt: 1, signal: new AbortController().signal };
      await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });
      const turn = tmpDb.fdb.sqlite.prepare("SELECT id FROM turns WHERE job_id = ?").get(claim.jobId) as { id: string };
      const res = await handleRunTurn(deps, { ...ctx, taskName: "runTurn" }, { turnId: turn.id });
      expect(res.outcome).toBe("failed");

      const job = tmpDb.fdb.sqlite.prepare("SELECT stage FROM jobs WHERE id = ?").get(claim.jobId) as { stage: string };
      expect(job.stage).toBe("failed");
      expect(listJobEvents(tmpDb.fdb, claim.jobId).some((e) => e.type === "turn.finished")).toBe(true);
    } finally {
      sandboxes.cleanupAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDb.cleanup();
    }
  });
});
