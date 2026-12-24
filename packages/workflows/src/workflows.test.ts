import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { HatchetClient } from "@hatchet-dev/typescript-sdk/v1";
import { HatchetWorkflowClient } from "./client.js";
import { HatchetWorkerRuntime } from "./worker.js";
import type { EvaluateJobStepResult, WorkflowHandlers } from "./types.js";

function makeTestHatchet(prefix: string) {
  const namespace = `${prefix}_${crypto.randomBytes(4).toString("hex")}_`;
  const hatchet = HatchetClient.init({
    token: process.env.TEST_HATCHET_TOKEN!,
    tenant_id: process.env.TEST_HATCHET_TENANT_ID,
    host_port: process.env.TEST_HATCHET_GRPC_ADDRESS!,
    api_url: process.env.TEST_HATCHET_API_URL!,
    namespace,
    tls_config: { tls_strategy: "none" },
    log_level: "OFF",
  });
  return {
    hatchet,
    workflows: new HatchetWorkflowClient(hatchet, { dashboardUrl: process.env.TEST_HATCHET_API_URL ?? null }),
    namespace,
  };
}

async function waitForCondition(
  fn: () => Promise<boolean> | boolean,
  opts: { timeoutMs?: number; label?: string } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 25_000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${opts.label ?? "condition"}`);
}

function noopHandlers(overrides: Partial<WorkflowHandlers> = {}): WorkflowHandlers {
  return {
    evaluateJobStep: async () => ({
      missing: true,
      step: { kind: "wait", wakeAfterMs: 60_000, reason: "done" },
      attempt: 1,
      stage: "merged",
      sandboxId: null,
      sandboxState: "none",
    }),
    executeJobStep: async () => ({}),
    runTurn: async () => ({ outcome: "completed" }),
    openPr: async () => ({ prNumber: 1 }),
    runChecks: async () => ({ status: "passed" }),
    runCommand: async () => ({ status: "succeeded" }),
    buildBaseSnapshot: async () => ({ imageTag: null }),
    buildWarmSnapshot: async () => ({ imageTag: null }),
    syncRepo: async () => ({ found: true }),
    pollSources: async () => ({ claimed: 0 }),
    sweepSandboxes: async () => ({ terminatedOrphans: 0 }),
    chatSync: async () => ({ sent: 0 }),
    reconcile: async () => ({ ok: true }),
    retention: async () => ({ archived: 0, pruned: 0 }),
    ...overrides,
  };
}

describe("@factory/workflows (Embedded Hatchet)", () => {
  it("deduplicates tasks by idempotency key and cancels running tasks via AbortSignal", async () => {
    const th = makeTestHatchet("wf_dedupe");
    let aborted = false;
    let runCommandCalls = 0;

    const runtime = new HatchetWorkerRuntime(
      th.hatchet,
      noopHandlers({
        chatSync: async (_ctx, args) => ({ echoed: args.msg }),
        runCommand: async (ctx) => {
          runCommandCalls++;
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 15_000);
            ctx.signal.addEventListener(
              "abort",
              () => {
                aborted = true;
                clearTimeout(t);
                resolve();
              },
              { once: true },
            );
          });
          return { aborted };
        },
      }),
      { workerPrefix: `w-${th.namespace}`, enableCrons: false },
    );

    await runtime.start();
    try {
      const first = await th.workflows.triggerTask(
        "chatSync",
        { msg: "hello" },
        { idempotencyKey: "chat-dedupe-1" },
      );
      expect(first.duplicate).toBe(false);

      const second = await th.workflows.triggerTask(
        "chatSync",
        { msg: "hello" },
        { idempotencyKey: "chat-dedupe-1" },
      );
      expect(second.duplicate).toBe(true);
      expect(second.runId).toBe(first.runId);

      await waitForCondition(
        async () => (await th.workflows.getRunStatus(first.runId)) === "succeeded",
        { label: "chatSync succeeded" },
      );

      const cmd = await th.workflows.triggerTask(
        "runCommand",
        { command: "sleep 15" },
        { idempotencyKey: "cmd-cancel-1", priority: 3 },
      );
      await waitForCondition(() => runCommandCalls === 1, { label: "runCommand started" });
      const cancelRes = await th.workflows.cancelRun(cmd.runId);
      expect(["canceled", "cancel_requested"]).toContain(cancelRes);
      await waitForCondition(() => aborted, { label: "AbortSignal received" });
    } finally {
      await runtime.stop();
    }
  });

  it("executes durable jobLifecycle through turn, event wait wake, PR open, and terminal completion", async () => {
    const th = makeTestHatchet("wf_dur");
    let phase: "initial" | "waiting" | "pr" | "done" = "initial";
    let turnsRan = 0;
    let prsOpened = 0;

    const runtime = new HatchetWorkerRuntime(
      th.hatchet,
      noopHandlers({
        evaluateJobStep: async (): Promise<EvaluateJobStepResult> => {
          if (phase === "initial") {
            return {
              missing: false,
              step: { kind: "dispatch_turn", turnKind: "initial" },
              attempt: 1,
              stage: "queued",
              sandboxId: null,
              sandboxState: "none",
            };
          }
          if (phase === "waiting") {
            return {
              missing: false,
              step: { kind: "wait", wakeAfterMs: 300_000, reason: "waiting_human" },
              attempt: 1,
              stage: "waiting",
              sandboxId: null,
              sandboxState: "suspended",
            };
          }
          if (phase === "pr") {
            return {
              missing: false,
              step: { kind: "open_pr", turnId: "turn_1" as never },
              attempt: 1,
              stage: "implementing",
              sandboxId: null,
              sandboxState: "running",
            };
          }
          return {
            missing: false,
            step: { kind: "wait", wakeAfterMs: 3600_000, reason: "done" },
            attempt: 1,
            stage: "merged",
            sandboxId: null,
            sandboxState: "terminated",
          };
        },
        executeJobStep: async (_ctx, input) => {
          if (input.step.kind === "dispatch_turn") {
            return { turnId: "turn_1", generation: 1 };
          }
          return {};
        },
        runTurn: async () => {
          turnsRan++;
          phase = "waiting";
          return { outcome: "waiting" };
        },
        openPr: async () => {
          prsOpened++;
          phase = "done";
          return { prNumber: 42 };
        },
      }),
      { workerPrefix: `w-${th.namespace}`, enableCrons: false },
    );

    await runtime.start();
    try {
      const started = await th.workflows.startJobLifecycle("job_dur_1");
      expect(started.duplicate).toBe(false);

      // Wait until turn 1 finishes and durable workflow enters waitFor(Or(Sleep, UserEvent)).
      await waitForCondition(() => turnsRan === 1 && phase === "waiting", {
        label: "initial turn finished",
      });
      await new Promise((r) => setTimeout(r, 400));

      // Human answers -> state moves to PR requested, signal wakes durable workflow immediately.
      phase = "pr";
      await th.workflows.signalJob("job_dur_1", "answer");

      await waitForCondition(() => prsOpened === 1 && phase === "done", {
        label: "PR opened after signal wake",
      });
      await waitForCondition(
        async () => (await th.workflows.getRunStatus(started.runId)) === "succeeded",
        { label: "durable jobLifecycle completed" },
      );
    } finally {
      await runtime.stop();
    }
  });
});
