import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChatRegistry } from "@factory/chat";
import { HARNESSES, HARNESS_IDS, type SandboxId } from "@factory/core";
import { DriverHost } from "@factory/driver/host";
import { claimJob, DashboardSourceAdapter, SourceRegistry } from "@factory/sources";
import {
  createTempDatabase,
  createTestHatchet,
  FakeGitHubAdapter,
  FakeTeamsAdapter,
  LocalSandboxProvider,
  writeFakeAcpAgent,
} from "@factory/testing";
import { describe, expect, it } from "vitest";
import type { WorkerDeps } from "../../apps/worker/src/services.js";
import {
  handleEvaluateJobStep,
  handleExecuteJobStep,
  handleRunTurn,
} from "../../apps/worker/src/tasks/pipeline.js";

describe("acceptance: all 4 harnesses E2E", () => {
  for (const harness of HARNESS_IDS) {
    it(`runs ${HARNESSES[harness].label} (${harness}) and persists session ID and usage`, async () => {
      const tmpDb = await createTempDatabase();
      const th = await createTestHatchet(`acc-h-${harness}`);
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `acc-h-${harness}-`));
      const sandboxes = new LocalSandboxProvider(tmpDir);
      const fakeAcp = writeFakeAcpAgent(path.join(tmpDir, "agent"), "pr");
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
          new DriverHost(sandboxes, id, {
            paths: sandboxes.pathsFor(id),
            nodeBin: process.execPath,
          }),
        turnCommandOverride: () => ({ command: process.execPath, args: [fakeAcp] }),
      };

      try {
        const claim = await claimJob(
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

        const baseCtx = {
          runId: "r1",
          attempt: 1,
          signal: new AbortController().signal,
        };

        // Step 1: announce_claim, Step 2: dispatch_turn.
        for (let i = 0; i < 3; i++) {
          const ev = await handleEvaluateJobStep(
            deps,
            { ...baseCtx, taskName: "evaluateJobStep" },
            { jobId: claim.jobId, nowMs: Date.now() },
          );
          if (ev.step.kind === "dispatch_turn") {
            await handleExecuteJobStep(
              deps,
              { ...baseCtx, taskName: "executeJobStep" },
              { jobId: claim.jobId, attempt: ev.attempt, step: ev.step },
            );
            break;
          }
          await handleExecuteJobStep(
            deps,
            { ...baseCtx, taskName: "executeJobStep" },
            { jobId: claim.jobId, attempt: ev.attempt, step: ev.step },
          );
        }

        const turn = await tmpDb.fdb.queryOne<{ id: string }>(
          "SELECT id FROM turns WHERE job_id = $1",
          [claim.jobId],
        );
        expect(turn).toBeDefined();
        const res = await handleRunTurn(
          deps,
          { ...baseCtx, taskName: "runTurn" },
          { turnId: turn!.id },
        );
        expect(res.outcome).toBe("pr_requested");

        const row = await tmpDb.fdb.queryOne<{
          harness: string;
          session_id: string | null;
          input_tokens: number | string;
          output_tokens: number | string;
          cost_usd: string | null;
        }>(
          "SELECT harness, session_id, input_tokens, output_tokens, cost_usd FROM turns WHERE id = $1",
          [turn!.id],
        );
        expect(row).toBeDefined();
        expect(row!.harness).toBe(harness);
        expect(row!.session_id).toBeTruthy();
        expect(Number(row!.input_tokens)).toBe(120);
        expect(Number(row!.output_tokens)).toBe(80);
        expect(Number(row!.cost_usd)).toBeCloseTo(0.01);
      } finally {
        sandboxes.cleanupAll();
        fs.rmSync(tmpDir, { recursive: true, force: true });
        await tmpDb.cleanup();
      }
    });
  }
});
