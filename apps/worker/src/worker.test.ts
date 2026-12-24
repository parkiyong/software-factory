import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChatRegistry } from "@factory/chat";
import { SandboxId } from "@factory/core";
import { getJobWorkflowRunId } from "@factory/db";
import { DriverHost } from "@factory/driver/host";
import { DashboardSourceAdapter, GitHubIssuesSourceAdapter, SourceRegistry, claimJob } from "@factory/sources";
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
import { createWorkerRuntime } from "./index.js";
import { startInternalServer } from "./internal-server.js";
import type { WorkerDeps } from "./services.js";
import { handleReconcile } from "./tasks/ops.js";

describe("@factory/worker end-to-end pipeline", () => {
  it("drives a ticket end-to-end via Hatchet durable jobLifecycle through turn, PR, checks, auto-merge, Lens RPC, and Teams card", async () => {
    const tmpDb = await createTempDatabase();
    const th = await createTestHatchet("wk-e2e");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "factory-wk-sb-"));
    const sandboxes = new LocalSandboxProvider(tmpDir);
    const gitHost = new FakeGitHubAdapter();
    const teams = new FakeTeamsAdapter();
    const fakeAcp = writeFakeAcpAgent(path.join(tmpDir, "agent"), "pr");
    const sources = new SourceRegistry()
      .register(new DashboardSourceAdapter())
      .register(new GitHubIssuesSourceAdapter(gitHost));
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
      driverHostFor: (sbId: SandboxId) =>
        new DriverHost(sandboxes, sbId, {
          paths: sandboxes.pathsFor(sbId),
          nodeBin: process.execPath,
        }),
      turnCommandOverride: () => ({ command: process.execPath, args: [fakeAcp] }),
    };

    const runtime = createWorkerRuntime(deps, {
      enableCrons: false,
      maxConcurrentJobs: 2,
      workerPrefix: th.namespace,
    });
    const server = startInternalServer(deps, runtime.workerId, { port: 0, secret: "rpc-secret" });

    try {
      if (!server.listening) {
        await new Promise<void>((resolve, reject) => {
          server.once("listening", resolve);
          server.once("error", reject);
        });
      }
      const addr = server.address() as { port: number };

      const claim = await claimJob(
        tmpDb.fdb,
        {
          source: "dashboard",
          externalId: "sub-1",
          jobKey: "DASH-1",
          repo: "acme/demo",
          title: "Add ping endpoint",
          description: "Return ok",
          url: null,
        },
        "operator:alice",
      );
      expect(claim.kind).toBe("claimed");
      if (claim.kind !== "claimed") return;

      // Pre-init sandbox git repo for clean changes() inspection.
      const sbId = SandboxId.parse(`sb-${claim.jobId}-a1`);
      await sandboxes.create({
        id: sbId,
        name: "pre",
        role: "job",
        source: { kind: "base-image", image: "local" },
      });
      const paths = sandboxes.pathsFor(sbId);
      execFileSync("git", ["init", "-b", "main"], { cwd: paths.repoDir });
      execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: paths.repoDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: paths.repoDir });
      fs.writeFileSync(path.join(paths.repoDir, "ping.ts"), "export const ok = true;\n", "utf8");
      execFileSync("git", ["add", "."], { cwd: paths.repoDir });
      execFileSync("git", ["commit", "-m", "init"], { cwd: paths.repoDir });
      fs.writeFileSync(path.join(paths.repoDir, "ping.ts"), "export const ok = 'pong';\n", "utf8");

      // Verify internal Lens RPC auth before starting workflow.
      const unauth = await fetch(`http://127.0.0.1:${addr.port}/internal/lens`, {
        method: "POST",
        body: JSON.stringify({ jobId: claim.jobId, kind: "tree" }),
      });
      expect(unauth.status).toBe(401);

      // Start Hatchet worker runtime and trigger the single durable jobLifecycle workflow!
      await runtime.start();
      const started = await th.workflows.startJobLifecycle(claim.jobId);
      expect(started.duplicate).toBe(false);

      // Wait until the durable workflow has merged the PR, terminated the sandbox, and reached terminal state.
      await waitForCondition(
        async () => {
          const row = await tmpDb.fdb.queryOne<{ stage: string }>(
            "SELECT stage FROM jobs WHERE id = $1",
            [claim.jobId],
          );
          const att = await tmpDb.fdb.queryOne<{ sandbox_state: string }>(
            "SELECT sandbox_state FROM attempts WHERE job_id = $1 AND attempt = 1",
            [claim.jobId],
          );
          return row?.stage === "merged" && att?.sandbox_state === "terminated";
        },
        { timeoutMs: 45_000, label: "jobLifecycle reaches merged + terminated sandbox" },
      );

      expect(gitHost.merges).toHaveLength(1);
      expect(await getJobWorkflowRunId(tmpDb.fdb, claim.jobId)).toBe(started.runId);

      // Wait briefly for chatSync notification to complete.
      await waitForCondition(() => teams.notifications.some((c) => c.kind === "merged"), {
        timeoutMs: 15_000,
        label: "Teams merged card delivered",
      });

      // After merge completes and sandbox is terminated, Lens reports 410 sandbox_gone.
      const gone = await fetch(`http://127.0.0.1:${addr.port}/internal/lens`, {
        method: "POST",
        headers: { authorization: "Bearer rpc-secret", "content-type": "application/json" },
        body: JSON.stringify({ jobId: claim.jobId, kind: "tree" }),
      });
      expect(gone.status).toBe(410);

      // Reconcile records heartbeats cleanly.
      const ctx = {
        runId: "r-reconcile",
        taskName: "reconcile" as const,
        attempt: 1,
        signal: new AbortController().signal,
      };
      await handleReconcile(deps, ctx, { epochMinute: 100 });
      const hb = await tmpDb.fdb.queryOne("SELECT name FROM heartbeats WHERE name = 'reconcile'");
      expect(hb).toBeDefined();
    } finally {
      server.close();
      await runtime.stop();
      sandboxes.cleanupAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await tmpDb.cleanup();
    }
  });
});
