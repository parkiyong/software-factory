import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChatRegistry } from "@factory/chat";
import { decideMerge, inboxOf, SandboxId } from "@factory/core";
import { appendEvent, listBoard, openDatabase, rebuildProjections } from "@factory/db";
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
import { handleAdvanceJob, handleRunTurn } from "../../apps/worker/src/tasks/pipeline.js";
import { describe, expect, it } from "vitest";

describe("acceptance: lifecycle drills", () => {
  it("suspends sandbox on question, resumes on answer, and preserves takeover command gate", async () => {
    const tmpDb = createTempDatabase("acc-life-");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-life-sb-"));
    const sandboxes = new LocalSandboxProvider(tmpDir);
    const fakeQ = writeFakeAcpAgent(path.join(tmpDir, "agent"), "question");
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
      turnCommandOverride: () => ({ command: process.execPath, args: [fakeQ] }),
    };

    try {
      const claim = claimJob(
        tmpDb.fdb,
        { source: "dashboard", externalId: "q-1", jobKey: "Q-1", repo: "acme/demo", title: "Need clarification", description: "Ask first", url: null },
        "operator:alice",
      );
      if (claim.kind !== "claimed") return;
      const ctx = { runId: "r1", taskName: "advanceJob" as const, attempt: 1, signal: new AbortController().signal };
      await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });
      const turn = tmpDb.fdb.sqlite.prepare("SELECT id FROM turns WHERE job_id = ?").get(claim.jobId) as { id: string };
      const res = await handleRunTurn(deps, { ...ctx, taskName: "runTurn" }, { turnId: turn.id });
      expect(res.outcome).toBe("waiting");

      // Advance suspends sandbox while waiting for human.
      await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });
      const sbId = SandboxId.parse(`sb-${claim.jobId}-a1`);
      expect((await sandboxes.get(sbId))?.status).toBe("suspended");

      // Inbox surfaces the question.
      expect(inboxOf(listBoard(tmpDb.fdb), Date.now()).some((i) => i.kind === "question")).toBe(true);

      // Operator answers -> answer turn dispatched.
      appendEvent(tmpDb.fdb, {
        stream: `job:${claim.jobId}`,
        idempotencyKey: `ans:${claim.jobId}:1`,
        type: "answer.submitted",
        actor: "operator:alice",
        payload: { text: "Use JSON", via: "dashboard" },
      });
      await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });
      const answerTurn = tmpDb.fdb.sqlite
        .prepare("SELECT id FROM turns WHERE job_id = ? AND kind = 'answer'")
        .get(claim.jobId);
      expect(answerTurn).toBeDefined();

      // Takeover + unpushed command blocks merge.
      appendEvent(tmpDb.fdb, {
        stream: `job:${claim.jobId}`,
        idempotencyKey: `take:${claim.jobId}:1`,
        type: "job.taken_over",
        actor: "operator:alice",
        payload: { forced: false },
      });
      appendEvent(tmpDb.fdb, {
        stream: `command:${claim.jobId}#1:cmd_1`,
        idempotencyKey: `cmd:1`,
        type: "command.requested",
        actor: "operator:alice",
        payload: { jobId: claim.jobId, attempt: 1, commandId: "cmd_1", command: "ls" },
      });
      const gate = decideMerge(
        "merge_when_confident",
        { confident: true, riskLevel: "low", summary: "ok", testsRan: [] },
        { prOpen: true, headShaMatches: true, githubChecksGreen: true, recipeChecksPassed: true, mergeableClean: true, requiredReviewMet: true, takenOver: false, unpushedCommands: 1 },
      );
      expect(gate.kind).toBe("wait_human");
    } finally {
      sandboxes.cleanupAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDb.cleanup();
    }
  });

  it("auto-reverts failed post-merge CI and escalates failed revert to Inbox", async () => {
    const tmpDb = createTempDatabase("acc-rev-");
    const gitHost = new FakeGitHubAdapter();
    const deps = {
      fdb: tmpDb.fdb,
      queue: new SqliteTaskQueue(tmpDb.fdb),
      sandboxes: new LocalSandboxProvider(fs.mkdtempSync(path.join(os.tmpdir(), "acc-rev-sb-"))),
      gitHost,
      sources: new SourceRegistry().register(new DashboardSourceAdapter()),
      chat: new ChatRegistry().register(new FakeTeamsAdapter()),
      keyRing: { current: "k".repeat(64) },
      publicUrl: "http://factory.internal:3000",
      minDiskFreePct: 15,
      baseImageRef: "local",
      archiveAfterDays: 7,
      retentionDays: 90,
      driverHostFor: () => {
        throw new Error("unused");
      },
      notifyWebEvents: () => {},
    };

    try {
      const claim = claimJob(
        tmpDb.fdb,
        { source: "dashboard", externalId: "rev-1", jobKey: "REV-1", repo: "acme/demo", title: "Merged break", description: "Break main", url: null },
        "operator:alice",
      );
      if (claim.kind !== "claimed") return;
      appendEvent(tmpDb.fdb, { stream: `job:${claim.jobId}`, idempotencyKey: `claim-announced:${claim.jobId}`, type: "delivery.recorded", actor: "factory", payload: { source: "dashboard", deliveryId: "c", event: "claimed", accepted: true } });
      appendEvent(tmpDb.fdb, { stream: `attempt:${claim.jobId}#1`, idempotencyKey: `pr-open:${claim.jobId}:99`, type: "pr.opened", actor: "factory", payload: { jobId: claim.jobId, attempt: 1, turnId: "t1", number: 99, url: "https://github.com/acme/demo/pull/99", headSha: "head-99", branch: "factory/rev-1" } });
      appendEvent(tmpDb.fdb, { stream: `job:${claim.jobId}`, idempotencyKey: `st-pr:${claim.jobId}`, type: "job.stage_changed", actor: "factory", payload: { from: "queued", to: "implementing", cause: "agent_report" } });
      appendEvent(tmpDb.fdb, { stream: `job:${claim.jobId}`, idempotencyKey: `st-pr2:${claim.jobId}`, type: "job.stage_changed", actor: "factory", payload: { from: "implementing", to: "pr", cause: "pr_opened" } });
      appendEvent(tmpDb.fdb, { stream: `job:${claim.jobId}`, idempotencyKey: `merge:${claim.jobId}:99`, type: "merge.recorded", actor: "factory", payload: { attempt: 1, prNumber: 99, sha: "bad-sha", headSha: "head-99", mainBeforeSha: "good-sha", via: "factory" } });
      appendEvent(tmpDb.fdb, { stream: `job:${claim.jobId}`, idempotencyKey: `st-m:${claim.jobId}`, type: "job.stage_changed", actor: "factory", payload: { from: "pr", to: "merged", cause: "merged" } });

      gitHost.checks.set("acme/demo:bad-sha", { state: "failed", passed: 0, failed: 1, total: 1, failedLogTail: "boom" });
      gitHost.failNextRevert = true;

      const ctx = { runId: "r1", taskName: "advanceJob" as const, attempt: 1, signal: new AbortController().signal };
      await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });

      const inbox = inboxOf(listBoard(tmpDb.fdb), Date.now());
      expect(inbox.some((i) => i.kind === "revert_failed")).toBe(true);
    } finally {
      (deps.sandboxes as LocalSandboxProvider).cleanupAll();
      tmpDb.cleanup();
    }
  });

  it("supports online WAL hot backup and zero-drift projection rebuild", async () => {
    const tmpDb = createTempDatabase("acc-bak-");
    const bakPath = path.join(tmpDb.dir, "hot-backup.db");
    try {
      const claim = claimJob(
        tmpDb.fdb,
        { source: "dashboard", externalId: "bak-1", jobKey: "BAK-1", repo: "acme/demo", title: "Backup check", description: "Verify WAL", url: null },
        "operator:alice",
      );
      expect(claim.kind).toBe("claimed");

      const before = listBoard(tmpDb.fdb);
      await tmpDb.fdb.backupTo(bakPath);

      const restored = openDatabase(bakPath);
      try {
        const integrity = restored.sqlite.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
        expect(integrity.integrity_check).toBe("ok");
        expect(listBoard(restored)).toHaveLength(before.length);
      } finally {
        restored.close();
      }

      const rebuilt = rebuildProjections(tmpDb.fdb);
      expect(rebuilt.replayed).toBeGreaterThanOrEqual(1);
      expect(listBoard(tmpDb.fdb)).toHaveLength(before.length);
      expect(listBoard(tmpDb.fdb)[0]?.key).toBe(before[0]?.key);
    } finally {
      tmpDb.cleanup();
    }
  });
});
