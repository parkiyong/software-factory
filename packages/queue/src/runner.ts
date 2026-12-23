import crypto from "node:crypto";
import type { SqliteTaskQueue } from "./queue.js";
import type { TaskHandler, TaskName, TaskPoolConfig, TaskRunRecord } from "./types.js";

export interface TaskRunnerOptions {
  workerId?: string;
  pools: readonly TaskPoolConfig[];
  handlers: Partial<Record<TaskName, TaskHandler>>;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  reapIntervalMs?: number;
  leaseDurationMs?: number;
  onReconcileTick?: (epochMinute: number) => Promise<void>;
}

export class TaskRunner {
  public readonly workerId: string;
  private readonly active = new Map<string, AbortController>();
  private readonly poolActive = new Map<string, number>();
  private stopped = true;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private reapTimer: ReturnType<typeof setInterval> | null = null;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private draining = false;

  constructor(
    private readonly queue: SqliteTaskQueue,
    private readonly opts: TaskRunnerOptions,
  ) {
    this.workerId = opts.workerId ?? `worker-${crypto.randomUUID().slice(0, 8)}`;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    const pollMs = this.opts.pollIntervalMs ?? 1_000;
    const reapMs = this.opts.reapIntervalMs ?? 30_000;

    this.pollTimer = setInterval(() => this.wake(), pollMs);
    this.reapTimer = setInterval(() => {
      this.queue.reapExpiredLeases();
      this.wake();
    }, reapMs);
    if (this.opts.onReconcileTick) {
      this.schedulerTimer = setInterval(() => void this.tickScheduler(), 60_000);
      void this.tickScheduler();
    }
    this.wake();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.reapTimer) clearInterval(this.reapTimer);
    if (this.schedulerTimer) clearInterval(this.schedulerTimer);
    this.pollTimer = null;
    this.reapTimer = null;
    this.schedulerTimer = null;
    for (const controller of this.active.values()) {
      controller.abort(new Error("worker shutting down"));
    }
    const deadline = Date.now() + 5_000;
    while (this.active.size > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  cancelLocal(runId: string): boolean {
    const controller = this.active.get(runId);
    if (!controller) return false;
    controller.abort(new Error("task canceled"));
    return true;
  }

  wake(): void {
    if (this.stopped || this.draining) return;
    this.draining = true;
    try {
      for (const pool of this.opts.pools) {
        for (;;) {
          const running = this.poolActive.get(pool.name) ?? 0;
          if (running >= pool.concurrency) break;
          const next = this.queue.claimNext(
            this.workerId,
            pool.taskNames,
            Date.now(),
            this.opts.leaseDurationMs ?? 60_000,
          );
          if (!next) break;
          this.poolActive.set(pool.name, running + 1);
          void this.execute(pool.name, next);
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private async tickScheduler(): Promise<void> {
    if (this.stopped || !this.opts.onReconcileTick) return;
    if (!this.queue.acquireSchedulerLock("reconcile", this.workerId, 55_000)) return;
    const epochMinute = Math.floor(Date.now() / 60_000);
    await this.opts.onReconcileTick(epochMinute);
    this.wake();
  }

  private async execute(poolName: string, record: TaskRunRecord): Promise<void> {
    const handler = this.opts.handlers[record.taskName];
    if (!handler) {
      this.queue.fail(record.id, this.workerId, `no handler registered for ${record.taskName}`);
      this.releasePool(poolName, record.id);
      return;
    }

    const controller = new AbortController();
    this.active.set(record.id, controller);
    const timeout = setTimeout(
      () => controller.abort(new Error(`task timed out after ${record.timeoutSeconds}s`)),
      record.timeoutSeconds * 1000,
    );
    const hbMs = this.opts.heartbeatIntervalMs ?? 20_000;
    const leaseMs = this.opts.leaseDurationMs ?? 60_000;
    const hb = setInterval(() => {
      try {
        const res = this.queue.heartbeat(record.id, this.workerId, leaseMs);
        if (res.cancelRequested) {
          controller.abort(new Error("task cancel requested"));
        }
      } catch {
        // Transient busy errors are retried on the next heartbeat interval.
      }
    }, hbMs);

    try {
      const result = await handler(
        {
          runId: record.id,
          taskName: record.taskName,
          attempt: record.attempt,
          signal: controller.signal,
        },
        record.args,
      );
      if (controller.signal.aborted) {
        this.queue.markCanceled(record.id, this.workerId);
      } else {
        this.queue.complete(record.id, this.workerId, result);
      }
    } catch (err) {
      if (controller.signal.aborted && String(controller.signal.reason).includes("cancel")) {
        this.queue.markCanceled(record.id, this.workerId);
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        this.queue.fail(record.id, this.workerId, msg);
      }
    } finally {
      clearTimeout(timeout);
      clearInterval(hb);
      this.releasePool(poolName, record.id);
      this.wake();
    }
  }

  private releasePool(poolName: string, runId: string): void {
    this.active.delete(runId);
    const cur = this.poolActive.get(poolName) ?? 1;
    this.poolActive.set(poolName, Math.max(0, cur - 1));
  }
}
