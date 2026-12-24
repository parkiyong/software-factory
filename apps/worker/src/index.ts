import { runMigrations, setJobWorkflowRunId } from "@factory/db";
import {
  HatchetWorkerRuntime,
  type HatchetWorkerRuntimeOptions,
  type WorkflowHandlers,
} from "@factory/workflows";
import { startInternalServer } from "./internal-server.js";
import { createDefaultWorkerDeps, type WorkerDeps } from "./services.js";
import {
  handleBuildBaseSnapshot,
  handleBuildWarmSnapshot,
  handleChatSync,
  handlePollSources,
  handleReconcile,
  handleRetention,
  handleSweepSandboxes,
  handleSyncRepo,
} from "./tasks/ops.js";
import {
  handleEvaluateJobStep,
  handleExecuteJobStep,
  handleOpenPr,
  handleRunChecks,
  handleRunCommand,
  handleRunTurn,
} from "./tasks/pipeline.js";

export function buildWorkflowHandlers(deps: WorkerDeps): WorkflowHandlers {
  return {
    onLifecycleStarted: async (jobId, workflowRunId) => {
      await setJobWorkflowRunId(deps.fdb, jobId, workflowRunId);
    },
    evaluateJobStep: (ctx, input) => handleEvaluateJobStep(deps, ctx, input),
    executeJobStep: (ctx, input) => handleExecuteJobStep(deps, ctx, input),
    runTurn: (ctx, args) => handleRunTurn(deps, ctx, args),
    openPr: (ctx, args) => handleOpenPr(deps, ctx, args),
    runChecks: (ctx, args) => handleRunChecks(deps, ctx, args),
    runCommand: (ctx, args) => handleRunCommand(deps, ctx, args),
    buildBaseSnapshot: (ctx) => handleBuildBaseSnapshot(deps, ctx),
    buildWarmSnapshot: (ctx, args) => handleBuildWarmSnapshot(deps, ctx, args),
    syncRepo: (ctx, args) => handleSyncRepo(deps, ctx, args),
    pollSources: () => handlePollSources(deps),
    sweepSandboxes: () => handleSweepSandboxes(deps),
    chatSync: (ctx, args) => handleChatSync(deps, ctx, args),
    reconcile: (ctx, args) => handleReconcile(deps, ctx, args),
    retention: () => handleRetention(deps),
  };
}

export function createWorkerRuntime(
  deps: WorkerDeps,
  opts: HatchetWorkerRuntimeOptions = {},
): HatchetWorkerRuntime {
  return new HatchetWorkerRuntime(deps.hatchet, buildWorkflowHandlers(deps), opts);
}

async function main(): Promise<void> {
  const deps = await createDefaultWorkerDeps();
  await runMigrations(deps.fdb);
  const maxJobs = Number(process.env.FACTORY_MAX_CONCURRENT_JOBS ?? 4) || 4;
  const runtime = createWorkerRuntime(deps, { maxConcurrentJobs: maxJobs });
  const server = startInternalServer(deps, runtime.workerId);
  await runtime.start();

  console.log(`Software Factory worker (${runtime.workerId}) connected to Hatchet and running.`);

  const shutdown = async () => {
    console.log("Shutting down worker...");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        server.closeAllConnections?.();
        resolve();
      }, 5_000);
      timer.unref?.();
      server.close(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    await runtime.stop();
    await deps.fdb.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void main();
}

export { createDefaultWorkerDeps, type WorkerDeps } from "./services.js";
export { startInternalServer } from "./internal-server.js";
export * from "./tasks/pipeline.js";
export * from "./tasks/ops.js";
