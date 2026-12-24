import crypto from "node:crypto";
import type { HatchetClient, Worker } from "@hatchet-dev/typescript-sdk/v1";
import { buildWorkflows, type BuildWorkflowsOptions, type BuiltWorkflows } from "./definitions.js";
import type { WorkflowHandlers } from "./types.js";

export interface HatchetWorkerRuntimeOptions extends BuildWorkflowsOptions {
  workerPrefix?: string;
  maxConcurrentJobs?: number;
  durableSlots?: number;
  fastSlots?: number;
}

export class HatchetWorkerRuntime {
  public readonly workerId: string;
  public readonly workflows: BuiltWorkflows;
  private workers: Worker[] = [];
  private started = false;
  private startPromises: Array<Promise<void>> = [];

  constructor(
    private readonly hatchet: HatchetClient,
    handlers: WorkflowHandlers,
    private readonly opts: HatchetWorkerRuntimeOptions = {},
  ) {
    this.workerId = `${opts.workerPrefix ?? "factory"}-${crypto.randomUUID().slice(0, 8)}`;
    this.workflows = buildWorkflows(hatchet, handlers, opts);
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const maxJobs = this.opts.maxConcurrentJobs ?? 4;
    const durableSlots = this.opts.durableSlots ?? 200;
    const fastSlots = this.opts.fastSlots ?? 16;
    const prefix = this.opts.workerPrefix ?? "factory";

    const workflowsWorker = await this.hatchet.worker(`${prefix}-workflows`, {
      slots: fastSlots,
      durableSlots,
      handleKill: false,
      workflows: [
        this.workflows.jobLifecycle,
        this.workflows.evaluateJobStep,
        this.workflows.executeJobStep,
        this.workflows.openPr,
        this.workflows.syncRepo,
        this.workflows.chatSync,
        this.workflows.reconcile,
        this.workflows.pollSources,
        this.workflows.sweepSandboxes,
        this.workflows.retention,
      ],
    });

    const turnsWorker = await this.hatchet.worker(`${prefix}-turns`, {
      slots: maxJobs,
      handleKill: false,
      workflows: [
        this.workflows.runTurn,
        this.workflows.runChecks,
        this.workflows.runCommand,
        this.workflows.connectLogin,
      ],
    });

    const buildsWorker = await this.hatchet.worker(`${prefix}-builds`, {
      slots: 1,
      handleKill: false,
      workflows: [
        this.workflows.buildBaseSnapshot,
        this.workflows.buildWarmSnapshot,
      ],
    });

    this.workers = [workflowsWorker, turnsWorker, buildsWorker];
    // worker.start() resolves once stopped; kick off all 3 pools concurrently and wait briefly for registration.
    this.startPromises = this.workers.map((w) =>
      w.start().catch(() => {
        // Shutdown errors during stop() are ignored.
      }),
    );
    await new Promise((r) => setTimeout(r, 350));
  }

  async stop(timeoutMs = 5_000): Promise<void> {
    if (!this.started) return;
    this.started = false;
    const workers = this.workers;
    const starts = this.startPromises;
    this.workers = [];
    this.startPromises = [];

    const drain = (async () => {
      await Promise.allSettled(workers.map((w) => w.stop()));
      await Promise.allSettled(starts);
    })();

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        drain,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
