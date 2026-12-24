import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChatRegistry } from "@factory/chat";
import { SandboxId } from "@factory/core";
import { appendTurnLines, listJobEvents } from "@factory/db";
import { DriverHost } from "@factory/driver/host";
import { claimJob, DashboardSourceAdapter, SourceRegistry } from "@factory/sources";
import {
  createTempDatabase,
  createTestHatchet,
  FakeGitHubAdapter,
  FakeTeamsAdapter,
  LocalSandboxProvider,
  waitForCondition,
  writeFakeAcpAgent,
} from "@factory/testing";
import { describe, expect, it } from "vitest";
import { createWorkerRuntime } from "../../apps/worker/src/index.js";
import type { WorkerDeps } from "../../apps/worker/src/services.js";
import { handleOpenPr } from "../../apps/worker/src/tasks/pipeline.js";

function initRepo(repoDir: string): void {
  fs.rmSync(path.join(repoDir, ".git"), { recursive: true, force: true });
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
    const tmpDb = await createTempDatabase();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-crash-sb-"));
    const sandboxes = new LocalSandboxProvider(tmpDir);
    const fakeAcp = writeFakeAcpAgent(path.join(tmpDir, "agent"), "slow_stream");
    const sbId = SandboxId.parse("sb-crash-reattach");

    try {
      await sandboxes.create({
        id: sbId,
        name: "reattach",
        role: "job",
        source: { kind: "base-image", image: "local" },
      });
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

      // Simulate worker dying after capturing the first events.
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
      await appendTurnLines(tmpDb.fdb, "turn_crash_1", firstBatch);
      const afterSeq = firstBatch.length;

      // Second worker reattaches from afterSeq and replays to completion.
      const secondBatch: string[] = [];
      await host.follow("turn_crash_1", afterSeq, (line) => secondBatch.push(line), {
        maxDurationMs: 8000,
      });
      await appendTurnLines(tmpDb.fdb, "turn_crash_1", secondBatch);
      // Duplicate replay of firstBatch must be idempotently ignored.
      await appendTurnLines(tmpDb.fdb, "turn_crash_1", firstBatch);

      const rows = await tmpDb.fdb.query<{ version: number | string; type: string }>(
        "SELECT version, type FROM events WHERE stream = 'turn:turn_crash_1' ORDER BY version ASC",
      );
      expect(rows.length).toBeGreaterThanOrEqual(4);
      expect(rows.map((r) => Number(r.version))).toEqual(rows.map((_, i) => i + 1));
      expect(rows.at(-1)?.type).toBe("turn.ended");
    } finally {
      sandboxes.cleanupAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await tmpDb.cleanup();
    }
  });

  it("produces zero duplicate PRs or merges across duplicate Hatchet jobLifecycle starts and openPr retries", async () => {
    const tmpDb = await createTempDatabase();
    const th = await createTestHatchet("acc-idem");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-idem-sb-"));
    const sandboxes = new LocalSandboxProvider(tmpDir);
    const gitHost = new FakeGitHubAdapter();
    const teams = new FakeTeamsAdapter();
    const fakeAcp = writeFakeAcpAgent(path.join(tmpDir, "agent"), "pr");
    const sources = new SourceRegistry().register(new DashboardSourceAdapter());
    const chat = new ChatRegistry().register(teams);

    const deps: WorkerDeps = {
      fdb: tmpDb.fdb,
      hatchet: th.hatchet,
      workflows: th.workflows,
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
      driverHostFor: (id: SandboxId) =>
        new DriverHost(sandboxes, id, { paths: sandboxes.pathsFor(id), nodeBin: process.execPath }),
      turnCommandOverride: () => ({ command: process.execPath, args: [fakeAcp] }),
    };

    const runtime = createWorkerRuntime(deps, {
      enableCrons: false,
      maxConcurrentJobs: 2,
      workerPrefix: th.namespace,
    });

    try {
      const claim = await claimJob(
        tmpDb.fdb,
        {
          source: "dashboard",
          externalId: "idem-1",
          jobKey: "IDEM-1",
          repo: "acme/demo",
          title: "Idempotent PR",
          description: "Test",
          url: null,
        },
        "operator:alice",
      );
      expect(claim.kind).toBe("claimed");
      if (claim.kind !== "claimed") return;

      const sbId = SandboxId.parse(`sb-${claim.jobId}-a1`);
      await sandboxes.create({
        id: sbId,
        name: "pre",
        role: "job",
        source: { kind: "base-image", image: "local" },
      });
      initRepo(sandboxes.pathsFor(sbId).repoDir);

      await runtime.start();
      const firstStart = await th.workflows.startJobLifecycle(claim.jobId);
      const secondStart = await th.workflows.startJobLifecycle(claim.jobId);
      expect(firstStart.duplicate).toBe(false);
      expect(secondStart.duplicate).toBe(true);
      expect(secondStart.runId).toBe(firstStart.runId);

      await waitForCondition(
        async () => {
          const row = await tmpDb.fdb.queryOne<{ stage: string }>(
            "SELECT stage FROM jobs WHERE id = $1",
            [claim.jobId],
          );
          return row?.stage === "merged";
        },
        { timeoutMs: 45_000, label: "idempotent job reaches merged" },
      );

      // Re-invoking openPr directly must not create a second PR.
      const turn = await tmpDb.fdb.queryOne<{ id: string }>(
        "SELECT id FROM turns WHERE job_id = $1 ORDER BY n ASC LIMIT 1",
        [claim.jobId],
      );
      expect(turn).toBeDefined();
      await sandboxes.create({
        id: sbId,
        name: "retry-open-pr",
        role: "job",
        source: { kind: "base-image", image: "local" },
      });
      initRepo(sandboxes.pathsFor(sbId).repoDir);
      const host = deps.driverHostFor(sbId);
      await host.install();
      await handleOpenPr(
        deps,
        { runId: "r-retry", taskName: "openPr", attempt: 2, signal: new AbortController().signal },
        { jobId: claim.jobId, attempt: 1, turnId: turn!.id },
      );

      expect(gitHost.prs.size).toBe(1);
      expect(gitHost.merges).toHaveLength(1);
    } finally {
      await runtime.stop();
      sandboxes.cleanupAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await tmpDb.cleanup();
    }
  });

  it("handles agent crash (exit 137) cleanly without hanging", async () => {
    const tmpDb = await createTempDatabase();
    const th = await createTestHatchet("acc-exit");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-exit-sb-"));
    const sandboxes = new LocalSandboxProvider(tmpDir);
    const fakeAcp = writeFakeAcpAgent(path.join(tmpDir, "agent"), "crash");
    const deps: WorkerDeps = {
      fdb: tmpDb.fdb,
      hatchet: th.hatchet,
      workflows: th.workflows,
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
      driverHostFor: (id: SandboxId) =>
        new DriverHost(sandboxes, id, { paths: sandboxes.pathsFor(id), nodeBin: process.execPath }),
      turnCommandOverride: () => ({ command: process.execPath, args: [fakeAcp] }),
    };

    const runtime = createWorkerRuntime(deps, {
      enableCrons: false,
      maxConcurrentJobs: 2,
      workerPrefix: th.namespace,
    });

    try {
      const claim = await claimJob(
        tmpDb.fdb,
        {
          source: "dashboard",
          externalId: "crash-1",
          jobKey: "CRSH-1",
          repo: "acme/demo",
          title: "Crash test",
          description: "Should fail cleanly",
          url: null,
        },
        "operator:alice",
      );
      expect(claim.kind).toBe("claimed");
      if (claim.kind !== "claimed") return;

      await runtime.start();
      await th.workflows.startJobLifecycle(claim.jobId);

      await waitForCondition(
        async () => {
          const row = await tmpDb.fdb.queryOne<{ stage: string }>(
            "SELECT stage FROM jobs WHERE id = $1",
            [claim.jobId],
          );
          return row?.stage === "failed";
        },
        { timeoutMs: 30_000, label: "crashed job reaches failed" },
      );

      const events = await listJobEvents(tmpDb.fdb, claim.jobId);
      expect(events.some((e) => e.type === "turn.finished")).toBe(true);
    } finally {
      await runtime.stop();
      sandboxes.cleanupAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await tmpDb.cleanup();
    }
  });
});
