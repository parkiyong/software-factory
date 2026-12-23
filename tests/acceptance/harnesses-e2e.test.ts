import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChatRegistry } from "@factory/chat";
import { HARNESSES, HARNESS_IDS, type SandboxId } from "@factory/core";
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

describe("acceptance: all 4 harnesses E2E", () => {
  for (const harness of HARNESS_IDS) {
    it(`runs ${HARNESSES[harness].label} (${harness}) and persists session ID and usage`, async () => {
      const tmpDb = createTempDatabase(`acc-h-${harness}-`);
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `acc-h-${harness}-`));
      const sandboxes = new LocalSandboxProvider(tmpDir);
      const fakeAcp = writeFakeAcpAgent(path.join(tmpDir, "agent"), "pr");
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
          {
            source: "dashboard",
            externalId: `h-${harness}-1`,
            jobKey: `H-${harness.toUpperCase()}`,
            repo: "acme/demo",
            title: `Test ${harness}`,
            description: "Run E2E",
            url: null,
            harnessOverride: harness,
          },
          "operator:alice",
        );
        if (claim.kind !== "claimed") return;
        const ctx = { runId: "r1", taskName: "advanceJob" as const, attempt: 1, signal: new AbortController().signal };
        await handleAdvanceJob(deps, ctx, { jobId: claim.jobId });
        const turn = tmpDb.fdb.sqlite.prepare("SELECT id FROM turns WHERE job_id = ?").get(claim.jobId) as { id: string };
        const res = await handleRunTurn(deps, { ...ctx, taskName: "runTurn" }, { turnId: turn.id });
        expect(res.outcome).toBe("pr_requested");

        const row = tmpDb.fdb.sqlite
          .prepare("SELECT harness, session_id, input_tokens, output_tokens, cost_usd FROM turns WHERE id = ?")
          .get(turn.id) as {
          harness: string;
          session_id: string | null;
          input_tokens: number;
          output_tokens: number;
          cost_usd: string | null;
        };
        expect(row.harness).toBe(harness);
        expect(row.session_id).toBeTruthy();
        expect(row.input_tokens).toBe(120);
        expect(row.output_tokens).toBe(80);
        expect(Number(row.cost_usd)).toBeCloseTo(0.01);
      } finally {
        sandboxes.cleanupAll();
        fs.rmSync(tmpDir, { recursive: true, force: true });
        tmpDb.cleanup();
      }
    });
  }
});
