import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChatRegistry } from "@factory/chat";
import { SandboxId } from "@factory/core";
import { DriverHost } from "@factory/driver/host";
import { SqliteTaskQueue } from "@factory/queue";
import { DashboardSourceAdapter, GitHubIssuesSourceAdapter, SourceRegistry, claimJob } from "@factory/sources";
import {
  createTempDatabase,
  FakeGitHubAdapter,
  FakeTeamsAdapter,
  LocalSandboxProvider,
  writeFakeAcpAgent,
} from "@factory/testing";
import { describe, expect, it } from "vitest";
import { startInternalServer } from "./internal-server.js";
import type { WorkerDeps } from "./services.js";
import { createWorkerRunner } from "./index.js";
import { handleAdvanceJob, handleOpenPr, handleRunChecks, handleRunTurn } from "./tasks/pipeline.js";
import { handleReconcile } from "./tasks/ops.js";
import { execFileSync } from "node:child_process";

describe("@factory/worker end-to-end pipeline", () => {
  it("drives a ticket from claim through detached turn, PR open, auto-merge, and Teams card", async () => {
    const tmpDb = createTempDatabase("factory-wk-");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "factory-wk-sb-"));
    const sandboxes = new LocalSandboxProvider(tmpDir);
    const gitHost = new FakeGitHubAdapter();
    const teams = new FakeTeamsAdapter();
    const fakeAcp = writeFakeAcpAgent(path.join(tmpDir, "agent"), "pr");
    const queue = new SqliteTaskQueue(tmpDb.fdb);
    const sources = new SourceRegistry()
      .register(new DashboardSourceAdapter())
      .register(new GitHubIssuesSourceAdapter(gitHost));
    const chat = new ChatRegistry().register(teams);

    const deps: WorkerDeps = {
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
      driverHostFor: (sbId: SandboxId) =>
        new DriverHost(sandboxes, sbId, {
          paths: sandboxes.pathsFor(sbId),
          nodeBin: process.execPath,
        }),
      notifyWebEvents: () => {},
      turnCommandOverride: () => ({ command: process.execPath, args: [fakeAcp] }),
    };

    try {
      const claim = claimJob(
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
      await sandboxes.create({ id: sbId, name: "pre", role: "job", source: { kind: "base-image", image: "local" } });
      const paths = sandboxes.pathsFor(sbId);
      execFileSync("git", ["init", "-b", "main"], { cwd: paths.repoDir });
      execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: paths.repoDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: paths.repoDir });
      fs.writeFileSync(path.join(paths.repoDir, "ping.ts"), "export const ok = true;\n", "utf8");
      execFileSync("git", ["add", "."], { cwd: paths.repoDir });
      execFileSync("git", ["commit", "-m", "init"], { cwd: paths.repoDir });
      fs.writeFileSync(path.join(paths.repoDir, "ping.ts"), "export const ok = 'pong';\n", "utf8");

      const ctx = { runId: "r1", taskName: "advanceJob" as const, attempt: 1, signal: new AbortController().signal };
      await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });

      const turn = tmpDb.fdb.sqlite.prepare("SELECT id FROM turns WHERE job_id = ?").get(claim.jobId) as { id: string };
      await handleRunTurn(deps, { ...ctx, taskName: "runTurn" }, { turnId: turn.id });

      await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });
      await handleOpenPr(deps, { ...ctx, taskName: "openPr" }, { jobId: claim.jobId, attempt: 1, turnId: turn.id });

      // Verify internal Lens RPC auth + live tree read while sandbox is active.
      const runner = createWorkerRunner(deps, 1);
      const server = startInternalServer(deps, runner, { port: 0, secret: "rpc-secret" });
      try {
        if (!server.listening) {
          await new Promise<void>((resolve, reject) => {
            server.once("listening", resolve);
            server.once("error", reject);
          });
        }
        const addr = server.address() as { port: number };
        const unauth = await fetch(`http://127.0.0.1:${addr.port}/internal/lens`, {
          method: "POST",
          body: JSON.stringify({ jobId: claim.jobId, kind: "tree" }),
        });
        expect(unauth.status).toBe(401);

        const authed = await fetch(`http://127.0.0.1:${addr.port}/internal/lens`, {
          method: "POST",
          headers: { authorization: "Bearer rpc-secret", "content-type": "application/json" },
          body: JSON.stringify({ jobId: claim.jobId, kind: "tree" }),
        });
        expect(authed.status).toBe(200);
        const json = (await authed.json()) as { ok: boolean; value: { entries: Array<{ path: string }> } };
        expect(json.ok).toBe(true);
        expect(json.value.entries.some((e) => e.path === "ping.ts")).toBe(true);

        // Advance enqueues recipe checks, then runChecks records them, then advance observes CI, merges, and terminates sandbox.
        await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });
        const prRow = tmpDb.fdb.sqlite.prepare("SELECT pr_head_sha FROM jobs WHERE id = ?").get(claim.jobId) as { pr_head_sha: string };
        await handleRunChecks(deps, { ...ctx, taskName: "runChecks" }, { jobId: claim.jobId, attempt: 1, sha: prRow.pr_head_sha });
        await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });
        expect(gitHost.merges).toHaveLength(1);

        // After merge completes and sandbox is terminated, Lens reports 410 sandbox_gone.
        const gone = await fetch(`http://127.0.0.1:${addr.port}/internal/lens`, {
          method: "POST",
          headers: { authorization: "Bearer rpc-secret", "content-type": "application/json" },
          body: JSON.stringify({ jobId: claim.jobId, kind: "tree" }),
        });
        expect(gone.status).toBe(410);

        // Reconcile records heartbeats cleanly.
        await handleReconcile(deps, { ...ctx, taskName: "reconcile" }, { epochMinute: 100 });
        const hb = tmpDb.fdb.sqlite.prepare("SELECT name FROM heartbeats WHERE name = 'reconcile'").get();
        expect(hb).toBeDefined();
      } finally {
        server.close();
      }
    } finally {
      sandboxes.cleanupAll();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDb.cleanup();
    }
  });
});
