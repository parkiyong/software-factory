import { isTerminalWait } from "@factory/core";
import {
  ConcurrencyLimitStrategy,
  Or,
  Priority,
  SleepCondition,
  UserEventCondition,
  type Context,
  type Duration,
  type HatchetClient,
  type JsonObject,
  type TaskWorkflowDeclaration,
} from "@hatchet-dev/typescript-sdk/v1";
import {
  JOB_SIGNAL_EVENT,
  type EvaluateJobStepInput,
  type EvaluateJobStepResult,
  type ExecuteJobStepInput,
  type ExecuteJobStepResult,
  type JobLifecycleInput,
  type JobLifecycleOutput,
  type TaskContext,
  type TaskName,
  type WorkflowHandlers,
} from "./types.js";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export interface BuildWorkflowsOptions {
  enableCrons?: boolean;
  maxIterationsPerRun?: number;
  evictionTtl?: Duration;
}

export type AnyTaskDeclaration = TaskWorkflowDeclaration<JsonObject, JsonObject>;

export interface BuiltWorkflows {
  jobLifecycle: AnyTaskDeclaration;
  evaluateJobStep: AnyTaskDeclaration;
  executeJobStep: AnyTaskDeclaration;
  runTurn: AnyTaskDeclaration;
  openPr: AnyTaskDeclaration;
  runChecks: AnyTaskDeclaration;
  runCommand: AnyTaskDeclaration;
  buildBaseSnapshot: AnyTaskDeclaration;
  buildWarmSnapshot: AnyTaskDeclaration;
  syncRepo: AnyTaskDeclaration;
  pollSources: AnyTaskDeclaration;
  sweepSandboxes: AnyTaskDeclaration;
  chatSync: AnyTaskDeclaration;
  connectLogin: AnyTaskDeclaration;
  reconcile: AnyTaskDeclaration;
  retention: AnyTaskDeclaration;
}

function toTaskContext(taskName: TaskName, ctx: Context<JsonObject>): TaskContext {
  return {
    runId: ctx.workflowRunId(),
    taskName,
    attempt: ctx.retryCount() + 1,
    signal: ctx.abortController.signal,
  };
}

function unwrapPayload(input: JsonObject | undefined): Record<string, unknown> {
  if (!input || typeof input !== "object") return {};
  if ("payload" in input && input.payload && typeof input.payload === "object" && !Array.isArray(input.payload)) {
    return input.payload as Record<string, unknown>;
  }
  return input as Record<string, unknown>;
}

function asJson(value: unknown): JsonObject {
  return value as JsonObject;
}

export function buildWorkflows(
  hatchet: HatchetClient,
  handlers: WorkflowHandlers,
  opts: BuildWorkflowsOptions = {},
): BuiltWorkflows {
  const enableCrons = opts.enableCrons ?? true;
  const maxIterations = opts.maxIterationsPerRun ?? 150;
  const evictionTtl = opts.evictionTtl ?? "5m";

  const evaluateJobStep = hatchet.task<JsonObject, JsonObject>({
    name: "evaluateJobStep",
    executionTimeout: "30s",
    retries: 3,
    backoff: { factor: 2, maxSeconds: 30 },
    fn: async (input, ctx) =>
      asJson(
        await handlers.evaluateJobStep(
          toTaskContext("evaluateJobStep", ctx),
          input as unknown as EvaluateJobStepInput,
        ),
      ),
  });

  const executeJobStep = hatchet.task<JsonObject, JsonObject>({
    name: "executeJobStep",
    executionTimeout: "2m",
    retries: 3,
    backoff: { factor: 2, maxSeconds: 60 },
    fn: async (input, ctx) =>
      asJson(
        await handlers.executeJobStep(
          toTaskContext("executeJobStep", ctx),
          input as unknown as ExecuteJobStepInput,
        ),
      ),
  });

  const runTurn = hatchet.task<JsonObject, JsonObject>({
    name: "runTurn",
    executionTimeout: "3h",
    retries: 3,
    backoff: { factor: 2, maxSeconds: 300 },
    idempotency: {
      strategy: "ttl",
      expression: "input.idempotencyKey",
      ttlMs: SEVEN_DAYS_MS,
    },
    fn: async (input, ctx) =>
      asJson(await handlers.runTurn(toTaskContext("runTurn", ctx), unwrapPayload(input))),
  });

  const openPr = hatchet.task<JsonObject, JsonObject>({
    name: "openPr",
    executionTimeout: "5m",
    retries: 3,
    backoff: { factor: 2, maxSeconds: 60 },
    idempotency: {
      strategy: "ttl",
      expression: "input.idempotencyKey",
      ttlMs: SEVEN_DAYS_MS,
    },
    fn: async (input, ctx) =>
      asJson(await handlers.openPr(toTaskContext("openPr", ctx), unwrapPayload(input))),
  });

  const runChecks = hatchet.task<JsonObject, JsonObject>({
    name: "runChecks",
    executionTimeout: "15m",
    retries: 2,
    backoff: { factor: 2, maxSeconds: 60 },
    idempotency: {
      strategy: "ttl",
      expression: "input.idempotencyKey",
      ttlMs: SEVEN_DAYS_MS,
    },
    fn: async (input, ctx) =>
      asJson(await handlers.runChecks(toTaskContext("runChecks", ctx), unwrapPayload(input))),
  });

  const runCommand = hatchet.task<JsonObject, JsonObject>({
    name: "runCommand",
    executionTimeout: "3m",
    retries: 0,
    defaultPriority: Priority.HIGH,
    idempotency: {
      strategy: "ttl",
      expression: "input.idempotencyKey",
      ttlMs: SEVEN_DAYS_MS,
    },
    fn: async (input, ctx) =>
      asJson(await handlers.runCommand(toTaskContext("runCommand", ctx), unwrapPayload(input))),
  });

  const buildBaseSnapshot = hatchet.task<JsonObject, JsonObject>({
    name: "buildBaseSnapshot",
    executionTimeout: "30m",
    retries: 2,
    backoff: { factor: 2, maxSeconds: 120 },
    concurrency: {
      expression: "'base'",
      maxRuns: 1,
      limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN,
    },
    idempotency: {
      strategy: "ttl",
      expression: "input.idempotencyKey",
      ttlMs: SEVEN_DAYS_MS,
    },
    fn: async (input, ctx) =>
      asJson(
        await handlers.buildBaseSnapshot(
          toTaskContext("buildBaseSnapshot", ctx),
          unwrapPayload(input),
        ),
      ),
  });

  const buildWarmSnapshot = hatchet.task<JsonObject, JsonObject>({
    name: "buildWarmSnapshot",
    executionTimeout: "30m",
    retries: 2,
    backoff: { factor: 2, maxSeconds: 120 },
    concurrency: {
      expression: "input.payload.repo",
      maxRuns: 1,
      limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN,
    },
    idempotency: {
      strategy: "ttl",
      expression: "input.idempotencyKey",
      ttlMs: SEVEN_DAYS_MS,
    },
    fn: async (input, ctx) =>
      asJson(
        await handlers.buildWarmSnapshot(
          toTaskContext("buildWarmSnapshot", ctx),
          unwrapPayload(input),
        ),
      ),
  });

  const syncRepo = hatchet.task<JsonObject, JsonObject>({
    name: "syncRepo",
    executionTimeout: "5m",
    retries: 3,
    backoff: { factor: 2, maxSeconds: 60 },
    fn: async (input, ctx) =>
      asJson(await handlers.syncRepo(toTaskContext("syncRepo", ctx), unwrapPayload(input))),
  });

  const chatSync = hatchet.task<JsonObject, JsonObject>({
    name: "chatSync",
    executionTimeout: "2m",
    retries: 3,
    backoff: { factor: 2, maxSeconds: 60 },
    idempotency: {
      strategy: "ttl",
      expression: "input.idempotencyKey",
      ttlMs: SEVEN_DAYS_MS,
    },
    fn: async (input, ctx) =>
      asJson(await handlers.chatSync(toTaskContext("chatSync", ctx), unwrapPayload(input))),
  });

  const connectLogin = hatchet.task<JsonObject, JsonObject>({
    name: "connectLogin",
    executionTimeout: "10m",
    retries: 0,
    fn: async (input, ctx) =>
      asJson(
        handlers.connectLogin
          ? await handlers.connectLogin(toTaskContext("connectLogin", ctx), unwrapPayload(input))
          : { ok: false, error: "connectLogin handler not registered" },
      ),
  });

  const pollSources = hatchet.task<JsonObject, JsonObject>({
    name: "pollSources",
    executionTimeout: "5m",
    retries: 2,
    ...(enableCrons ? { onCrons: ["*/2 * * * *"] } : {}),
    fn: async (input, ctx) =>
      asJson(await handlers.pollSources(toTaskContext("pollSources", ctx), unwrapPayload(input))),
  });

  const sweepSandboxes = hatchet.task<JsonObject, JsonObject>({
    name: "sweepSandboxes",
    executionTimeout: "5m",
    retries: 2,
    ...(enableCrons ? { onCrons: ["*/10 * * * *"] } : {}),
    fn: async (input, ctx) =>
      asJson(
        await handlers.sweepSandboxes(toTaskContext("sweepSandboxes", ctx), unwrapPayload(input)),
      ),
  });

  const retention = hatchet.task<JsonObject, JsonObject>({
    name: "retention",
    executionTimeout: "10m",
    retries: 2,
    ...(enableCrons ? { onCrons: ["2 * * * *"] } : {}),
    fn: async (input, ctx) =>
      asJson(await handlers.retention(toTaskContext("retention", ctx), unwrapPayload(input))),
  });

  const reconcile = hatchet.task<JsonObject, JsonObject>({
    name: "reconcile",
    executionTimeout: "2m",
    retries: 1,
    ...(enableCrons ? { onCrons: ["* * * * *"] } : {}),
    fn: async (input, ctx) =>
      asJson(await handlers.reconcile(toTaskContext("reconcile", ctx), unwrapPayload(input))),
  });

  // Durable Job Lifecycle Workflow:
  // One long-lived, eviction-enabled Hatchet durable task per active job.
  // Every Postgres read (evaluateJobStep) and side effect (executeJobStep / runTurn / openPr / runChecks)
  // executes as a checkpointed child task so eviction recovery and restarts replay deterministically.
  const jobLifecycle: AnyTaskDeclaration = hatchet.durableTask<JsonObject, JsonObject>({
    name: "jobLifecycle",
    executionTimeout: "720h",
    retries: 3,
    evictionPolicy: {
      ttl: evictionTtl,
      allowCapacityEviction: true,
      priority: 0,
    },
    idempotency: {
      strategy: "status",
      expression: "input.idempotencyKey",
      fallbackTtlMs: THIRTY_DAYS_MS,
    },
    fn: async (rawInput, ctx) => {
      const input = rawInput as unknown as JobLifecycleInput;
      const { jobId } = input;
      if (handlers.onLifecycleStarted) {
        await handlers.onLifecycleStarted(jobId, ctx.workflowRunId());
      }

      let iterations = 0;
      for (; iterations < maxIterations; iterations++) {
        const loopStart = await ctx.now();
        const evalRes = (await evaluateJobStep.run(
          asJson({
            jobId,
            nowMs: loopStart.getTime(),
          } satisfies EvaluateJobStepInput),
        )) as unknown as EvaluateJobStepResult;

        if (evalRes.missing) {
          const out: JobLifecycleOutput = { status: "missing", iterations };
          return asJson(out);
        }

        const { step, attempt } = evalRes;

        if (step.kind === "wait") {
          if (isTerminalWait(step, evalRes)) {
            const out: JobLifecycleOutput = {
              status: "completed",
              stage: evalRes.stage,
              iterations: iterations + 1,
            };
            return asJson(out);
          }
          const sleepSeconds = Math.max(1, Math.ceil(step.wakeAfterMs / 1000));
          await ctx.waitFor(
            Or(
              new SleepCondition(`${sleepSeconds}s`),
              new UserEventCondition(
                JOB_SIGNAL_EVENT,
                "",
                undefined,
                undefined,
                jobId,
                loopStart.toISOString(),
              ),
            ),
          );
          continue;
        }

        if (step.kind === "dispatch_turn" || step.kind === "revive_turn") {
          const prep = (await executeJobStep.run(
            asJson({ jobId, attempt, step } satisfies ExecuteJobStepInput),
          )) as unknown as ExecuteJobStepResult;
          if (prep.turnId) {
            const generation =
              prep.generation ?? (step.kind === "revive_turn" ? step.generation : 1);
            const turnRef = await runTurn.runNoWait(
              asJson({
                idempotencyKey: `runTurn:${prep.turnId}:${generation}`,
                payload: { turnId: prep.turnId },
              }),
            );
            const turnRunId = await turnRef.getWorkflowRunId();
            await executeJobStep.run(
              asJson({
                jobId,
                attempt,
                step: {
                  kind: "record_turn_dispatched",
                  turnId: prep.turnId,
                  runId: turnRunId,
                  generation,
                },
              } satisfies ExecuteJobStepInput),
            );
            try {
              await turnRef.output;
            } catch {
              // Turn failed or was canceled (e.g., operator stop); the next evaluateJobStep decides revival/stop.
            }
          }
          continue;
        }

        if (step.kind === "open_pr") {
          await openPr.run(
            asJson({
              idempotencyKey: `openPr:${step.turnId}`,
              payload: { jobId, attempt, turnId: step.turnId },
            }),
          );
          continue;
        }

        if (step.kind === "start_checks") {
          await executeJobStep.run(
            asJson({ jobId, attempt, step } satisfies ExecuteJobStepInput),
          );
          await runChecks.run(
            asJson({
              idempotencyKey: `runChecks:${jobId}:${attempt}:${step.sha}`,
              payload: { jobId, attempt, sha: step.sha },
            }),
          );
          continue;
        }

        const stepRes = (await executeJobStep.run(
          asJson({ jobId, attempt, step } satisfies ExecuteJobStepInput),
        )) as unknown as ExecuteJobStepResult;
        if (stepRes.wakeAfterMs && stepRes.wakeAfterMs > 0) {
          const sleepSeconds = Math.max(1, Math.ceil(stepRes.wakeAfterMs / 1000));
          await ctx.waitFor(
            Or(
              new SleepCondition(`${sleepSeconds}s`),
              new UserEventCondition(
                JOB_SIGNAL_EVENT,
                "",
                undefined,
                undefined,
                jobId,
                loopStart.toISOString(),
              ),
            ),
          );
        }
      }

      // Bounded durable history handoff (continueAsNew pattern).
      const nextCont = (input.continuation ?? 0) + 1;
      await jobLifecycle.runNoWait(
        asJson({
          jobId,
          continuation: nextCont,
          idempotencyKey: `job:${jobId}:c${nextCont}`,
        } satisfies JobLifecycleInput),
      );
      const out: JobLifecycleOutput = { status: "continued", iterations };
      return asJson(out);
    },
  });

  return {
    jobLifecycle,
    evaluateJobStep,
    executeJobStep,
    runTurn,
    openPr,
    runChecks,
    runCommand,
    buildBaseSnapshot,
    buildWarmSnapshot,
    syncRepo,
    pollSources,
    sweepSandboxes,
    chatSync,
    connectLogin,
    reconcile,
    retention,
  };
}
