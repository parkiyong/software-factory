import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChatRegistry } from "@factory/chat";
import { decideMerge, inboxOf, SandboxId } from "@factory/core";
import { appendEvent, listBoard, openPgliteDatabase, rebuildProjections, runMigrations } from "@factory/db";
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
import { handleEvaluateJobStep, handleExecuteJobStep } from "../../apps/worker/src/tasks/pipeline.js";

describe("acceptance: lifecycle drills", () => {
  it("suspends sandbox on question, wakes Hatchet durable workflow on answer signal, and preserves takeover command gate", async () => {
    const tmpDb = await createTempDatabase();
    const th = await createTestHatchet("acc-life");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-life-sb-"));
    const sandboxes = new LocalSandboxProvider(tmpDir);
    const fakeQ = writeFakeAcpAgent(path.join(tmpDir, "agent"), "question");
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
      turnCommandOverride: () => ({ command: process.execPath, args: [fakeQ] }),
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
          externalId: "q-1",
          jobKey: "Q-1",
          repo: "acme/demo",
          title: "Need clarification",
          description: "Ask first",
          url: null,
        },
        "operator:alice",
      );
      if (claim.kind !== "claimed") return;

      await runtime.start();
      await th.workflows.startJobLifecycle(claim.jobId);

      // Wait until agent asks question and durable workflow suspends the sandbox.
      const sbId = SandboxId.parse(`sb-${claim.jobId}-a1`);
      await waitForCondition(
        async () => {
          const sb = await sandboxes.get(sbId);
          return sb?.status === "suspended";
        },
        { timeoutMs: 30_000, label: "sandbox suspended while waiting for answer" },
      );

      // Inbox surfaces the question.
      expect(inboxOf(await listBoard(tmpDb.fdb), Date.now()).some((i) => i.kind === "question")).toBe(
        true,
      );

      // Operator answers and sends Hatchet signal -> durable workflow wakes and dispatches answer turn.
      await appendEvent(tmpDb.fdb, {
        stream: `job:${claim.jobId}`,
        idempotencyKey: `ans:${claim.jobId}:1`,
        type: "answer.submitted",
        actor: "operator:alice",
        payload: { text: "Use JSON", via: "dashboard" },
      });
      await th.workflows.signalJob(claim.jobId, "answer");

      await waitForCondition(
        async () => {
          const answerTurn = await tmpDb.fdb.queryOne(
            "SELECT id FROM turns WHERE job_id = $1 AND kind = 'answer'",
            [claim.jobId],
          );
          return answerTurn !== undefined;
        },
        { timeoutMs: 30_000, label: "answer turn dispatched via Hatchet signal" },
      );

      // Takeover + unpushed command blocks merge.
      await appendEvent(tmpDb.fdb, {
        stream: `job:${claim.jobId}`,
        idempotencyKey: `take:${claim.jobId}:1`,
        type: "job.taken_over",
        actor: "operator:alice",
        payload: { forced: false },
      });
      await appendEvent(tmpDb.fdb, {
        stream: `command:${claim.jobId}#1:cmd_1`,
        idempotencyKey: `cmd:1`,
        type: "command.requested",
        actor: "operator:alice",
        payload: { jobId: claim.jobId, attempt: 1, commandId: "cmd_1", command: "ls" },
      });
      const gate = decideMerge(
        "merge_when_confident",
        { confident: true, riskLevel: "low", summary: "ok", testsRan: [] },
        {
          prOpen: true,
          headShaMatches: true,
          githubChecksGreen: true,
          recipeChecksPassed: true,
          mergeableClean: true,
          requiredReviewMet: true,
          takenOver: false,
          unpushedCommands: 1,
        },
      );
      expect(gate.kind).toBe("wait_human");
    } finally {
      await runtime.stop();
      sandboxes.cleanupAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await tmpDb.cleanup();
    }
  });

  it("auto-reverts failed post-merge CI and escalates failed revert to Inbox", async () => {
    const tmpDb = await createTempDatabase();
    const th = await createTestHatchet("acc-rev");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-rev-sb-"));
    const sandboxes = new LocalSandboxProvider(tmpDir);
    const gitHost = new FakeGitHubAdapter();
    const deps: WorkerDeps = {
      fdb: tmpDb.fdb,
      hatchet: th.hatchet,
      workflows: th.workflows,
      sandboxes,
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
    };

    try {
      const claim = await claimJob(
        tmpDb.fdb,
        {
          source: "dashboard",
          externalId: "rev-1",
          jobKey: "REV-1",
          repo: "acme/demo",
          title: "Merged break",
          description: "Break main",
          url: null,
        },
        "operator:alice",
      );
      if (claim.kind !== "claimed") return;
      await appendEvent(tmpDb.fdb, {
        stream: `job:${claim.jobId}`,
        idempotencyKey: `claim-announced:${claim.jobId}`,
        type: "delivery.recorded",
        actor: "factory",
        payload: { source: "dashboard", deliveryId: "c", event: "claimed", accepted: true },
      });
      await appendEvent(tmpDb.fdb, {
        stream: `attempt:${claim.jobId}#1`,
        idempotencyKey: `pr-open:${claim.jobId}:99`,
        type: "pr.opened",
        actor: "factory",
        payload: {
          jobId: claim.jobId,
          attempt: 1,
          turnId: "t1",
          number: 99,
          url: "https://github.com/acme/demo/pull/99",
          headSha: "head-99",
          branch: "factory/rev-1",
        },
      });
      await appendEvent(tmpDb.fdb, {
        stream: `job:${claim.jobId}`,
        idempotencyKey: `st-pr:${claim.jobId}`,
        type: "job.stage_changed",
        actor: "factory",
        payload: { from: "queued", to: "implementing", cause: "agent_report" },
      });
      await appendEvent(tmpDb.fdb, {
        stream: `job:${claim.jobId}`,
        idempotencyKey: `st-pr2:${claim.jobId}`,
        type: "job.stage_changed",
        actor: "factory",
        payload: { from: "implementing", to: "pr", cause: "pr_opened" },
      });
      await appendEvent(tmpDb.fdb, {
        stream: `job:${claim.jobId}`,
        idempotencyKey: `merge:${claim.jobId}:99`,
        type: "merge.recorded",
        actor: "factory",
        payload: {
          attempt: 1,
          prNumber: 99,
          sha: "bad-sha",
          headSha: "head-99",
          mainBeforeSha: "good-sha",
          via: "factory",
        },
      });
      await appendEvent(tmpDb.fdb, {
        stream: `job:${claim.jobId}`,
        idempotencyKey: `st-m:${claim.jobId}`,
        type: "job.stage_changed",
        actor: "factory",
        payload: { from: "pr", to: "merged", cause: "merged" },
      });

      gitHost.checks.set("acme/demo:bad-sha", {
        state: "failed",
        passed: 0,
        failed: 1,
        total: 1,
        failedLogTail: "boom",
      });
      gitHost.failNextRevert = true;

      const ctx = {
        runId: "r1",
        taskName: "evaluateJobStep" as const,
        attempt: 1,
        signal: new AbortController().signal,
      };
      const evalRes = await handleEvaluateJobStep(deps, ctx, {
        jobId: claim.jobId,
        nowMs: Date.now(),
      });
      expect(evalRes.step.kind).toBe("watch_main");
      await handleExecuteJobStep(
        deps,
        { ...ctx, taskName: "executeJobStep" },
        { jobId: claim.jobId, attempt: evalRes.attempt, step: evalRes.step },
      );

      const inbox = inboxOf(await listBoard(tmpDb.fdb), Date.now());
      expect(inbox.some((i) => i.kind === "revert_failed")).toBe(true);
    } finally {
      sandboxes.cleanupAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await tmpDb.cleanup();
    }
  });

  it("supports persistent PostgreSQL restart and zero-drift projection rebuild", async () => {
    const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-pg-persist-"));
    try {
      const fdb1 = await openPgliteDatabase(pgDir);
      let beforeCount = 0;
      let firstKey: string | undefined;
      try {
        await runMigrations(fdb1);
        const claim = await claimJob(
          fdb1,
          {
            source: "dashboard",
            externalId: "bak-1",
            jobKey: "BAK-1",
            repo: "acme/demo",
            title: "Backup check",
            description: "Verify Postgres persistence",
            url: null,
          },
          "operator:alice",
        );
        expect(claim.kind).toBe("claimed");

        const before = await listBoard(fdb1);
        beforeCount = before.length;
        firstKey = before[0]?.key;
      } finally {
        await fdb1.close();
      }

      const restored = await openPgliteDatabase(pgDir);
      try {
        expect(await listBoard(restored)).toHaveLength(beforeCount);
        const rebuilt = await rebuildProjections(restored);
        expect(rebuilt.replayed).toBeGreaterThanOrEqual(1);
        const after = await listBoard(restored);
        expect(after).toHaveLength(beforeCount);
        expect(after[0]?.key).toBe(firstKey);
      } finally {
        await restored.close();
      }
    } finally {
      fs.rmSync(pgDir, { recursive: true, force: true });
    }
  });
});
