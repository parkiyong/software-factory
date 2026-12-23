import { runMigrations } from "@factory/db";
import { TaskRunner, type TaskHandler, type TaskName } from "@factory/queue";
import { startInternalServer } from "./internal-server.js";
import { createDefaultWorkerDeps, type WorkerDeps } from "./services.js";
import {
  handleBuildBaseSnapshot,
  handleBuildWarmSnapshot,
  handleChatSync,
  handlePollSources,
  handleReconcile,
  handleRetention,
  handleSyncRepo,
} from "./tasks/ops.js";
import {
  handleAdvanceJob,
  handleOpenPr,
  handleRunChecks,
  handleRunCommand,
  handleRunTurn,
} from "./tasks/pipeline.js";

export function buildTaskHandlers(deps: WorkerDeps): Partial<Record<TaskName, TaskHandler>> {
  return {
    advanceJob: (ctx, args) => handleAdvanceJob(deps, ctx, args),
    runTurn: (ctx, args) => handleRunTurn(deps, ctx, args),
    openPr: (ctx, args) => handleOpenPr(deps, ctx, args),
    runChecks: (ctx, args) => handleRunChecks(deps, ctx, args),
    runCommand: (ctx, args) => handleRunCommand(deps, ctx, args),
    buildBaseSnapshot: (ctx) => handleBuildBaseSnapshot(deps, ctx),
    buildWarmSnapshot: (ctx, args) => handleBuildWarmSnapshot(deps, ctx, args),
    syncRepo: (ctx, args) => handleSyncRepo(deps, ctx, args),
    pollSources: () => handlePollSources(deps),
    chatSync: (ctx, args) => handleChatSync(deps, ctx, args),
    reconcile: (ctx, args) => handleReconcile(deps, ctx, args),
    retention: () => handleRetention(deps),
  };
}

export function createWorkerRunner(deps: WorkerDeps, maxJobs = 4): TaskRunner {
  return new TaskRunner(deps.queue, {
    pools: [
      {
        name: "fast",
        taskNames: ["advanceJob", "openPr", "syncRepo", "pollSources", "chatSync", "reconcile", "retention"],
        concurrency: 4,
      },
      {
        name: "turns",
        taskNames: ["runTurn", "runChecks", "runCommand", "connectLogin"],
        concurrency: maxJobs,
      },
      {
        name: "builds",
        taskNames: ["buildBaseSnapshot", "buildWarmSnapshot"],
        concurrency: 1,
      },
    ],
    handlers: buildTaskHandlers(deps),
    onReconcileTick: async (epochMinute) => {
      await deps.queue.start("reconcile", { epochMinute }, `reconcile:${epochMinute}`);
    },
  });
}

async function main(): Promise<void> {
  const deps = createDefaultWorkerDeps();
  runMigrations(deps.fdb);
  const maxJobs = Number(process.env.FACTORY_MAX_CONCURRENT_JOBS ?? 4) || 4;
  const runner = createWorkerRunner(deps, maxJobs);
  const server = startInternalServer(deps, runner);
  runner.start();

  console.log(`Software Factory worker (${runner.workerId}) running.`);

  const shutdown = async () => {
    console.log("Shutting down worker...");
    server.close();
    await runner.stop();
    deps.fdb.close();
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
