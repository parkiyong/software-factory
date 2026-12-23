import crypto from "node:crypto";
import type { FactoryDb } from "@factory/db";
import type { RunStatus, StartTaskOptions, TaskName, TaskRunRecord, TaskStarter } from "./types.js";

export interface QueueHooks {
  onEnqueued?: (taskName: TaskName, runId: string) => void;
  onCancelRequested?: (runId: string) => void;
}

interface RawTaskRow {
  id: string;
  task_name: string;
  idempotency_key: string;
  args_json: string;
  status: string;
  attempt: number;
  max_retries: number;
  timeout_seconds: number;
  run_after_ms: number;
  worker_id: string | null;
  lease_until_ms: number | null;
  cancel_requested_at_ms: number | null;
  result_json: string | null;
  last_error: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

function toRecord(row: RawTaskRow): TaskRunRecord {
  return {
    id: row.id,
    taskName: row.task_name as TaskName,
    idempotencyKey: row.idempotency_key,
    args: JSON.parse(row.args_json),
    status: row.status as TaskRunRecord["status"],
    attempt: row.attempt,
    maxRetries: row.max_retries,
    timeoutSeconds: row.timeout_seconds,
    runAfterMs: row.run_after_ms,
    workerId: row.worker_id,
    leaseUntilMs: row.lease_until_ms,
    cancelRequestedAtMs: row.cancel_requested_at_ms,
    result: row.result_json === null ? null : JSON.parse(row.result_json),
    lastError: row.last_error,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

export class SqliteTaskQueue implements TaskStarter {
  constructor(
    private readonly fdb: FactoryDb,
    private readonly hooks: QueueHooks = {},
  ) {}

  async start(
    taskName: TaskName,
    args: unknown,
    idempotencyKey: string,
    opts: StartTaskOptions = {},
  ): Promise<{ runId: string; duplicate: boolean }> {
    const nowMs = Date.now();
    const id = crypto.randomUUID();
    const maxRetries = opts.maxRetries ?? 3;
    const timeoutSeconds = opts.timeoutSeconds ?? 3600;
    const runAfterMs = opts.runAfterMs ?? nowMs;
    const argsJson = JSON.stringify(args ?? {});

    const out = this.fdb.runImmediate(() => {
      const existing = this.fdb.sqlite
        .prepare("SELECT id FROM task_runs WHERE idempotency_key = ?")
        .get(idempotencyKey) as { id: string } | undefined;
      if (existing) {
        return { runId: existing.id, duplicate: true };
      }
      this.fdb.sqlite
        .prepare(
          `INSERT INTO task_runs
           (id, task_name, idempotency_key, args_json, status, attempt, max_retries, timeout_seconds, run_after_ms, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?, ?)`,
        )
        .run(id, taskName, idempotencyKey, argsJson, maxRetries, timeoutSeconds, runAfterMs, nowMs, nowMs);
      return { runId: id, duplicate: false };
    });

    if (!out.duplicate) {
      this.hooks.onEnqueued?.(taskName, out.runId);
    }
    return out;
  }

  async status(runId: string): Promise<RunStatus> {
    const row = this.fdb.sqlite
      .prepare("SELECT status FROM task_runs WHERE id = ?")
      .get(runId) as { status: string } | undefined;
    return row ? (row.status as RunStatus) : "missing";
  }

  async cancel(runId: string): Promise<"canceled" | "cancel_requested" | "over" | "not_found"> {
    const nowMs = Date.now();
    const result = this.fdb.runImmediate(() => {
      const row = this.fdb.sqlite
        .prepare("SELECT status FROM task_runs WHERE id = ?")
        .get(runId) as { status: string } | undefined;
      if (!row) return "not_found" as const;
      if (row.status === "succeeded" || row.status === "failed" || row.status === "canceled") {
        return "over" as const;
      }
      if (row.status === "pending") {
        this.fdb.sqlite
          .prepare("UPDATE task_runs SET status = 'canceled', cancel_requested_at_ms = ?, updated_at_ms = ? WHERE id = ?")
          .run(nowMs, nowMs, runId);
        return "canceled" as const;
      }
      this.fdb.sqlite
        .prepare("UPDATE task_runs SET cancel_requested_at_ms = ?, updated_at_ms = ? WHERE id = ?")
        .run(nowMs, nowMs, runId);
      return "cancel_requested" as const;
    });

    if (result === "cancel_requested") {
      this.hooks.onCancelRequested?.(runId);
    }
    return result;
  }

  claimNext(
    workerId: string,
    taskNames: readonly TaskName[],
    nowMs = Date.now(),
    leaseMs = 60_000,
  ): TaskRunRecord | null {
    if (taskNames.length === 0) return null;
    const placeholders = taskNames.map(() => "?").join(",");
    return this.fdb.runImmediate(() => {
      const row = this.fdb.sqlite
        .prepare(
          `UPDATE task_runs
           SET status = 'running',
               worker_id = ?,
               attempt = attempt + 1,
               lease_until_ms = ?,
               updated_at_ms = ?
           WHERE id = (
             SELECT id FROM task_runs
             WHERE status = 'pending'
               AND run_after_ms <= ?
               AND task_name IN (${placeholders})
             ORDER BY run_after_ms ASC, created_at_ms ASC
             LIMIT 1
           )
           RETURNING *`,
        )
        .get(workerId, nowMs + leaseMs, nowMs, nowMs, ...taskNames) as RawTaskRow | undefined;
      return row ? toRecord(row) : null;
    });
  }

  heartbeat(runId: string, workerId: string, leaseMs = 60_000, nowMs = Date.now()): { cancelRequested: boolean } {
    return this.fdb.runImmediate(() => {
      const row = this.fdb.sqlite
        .prepare(
          `UPDATE task_runs
           SET lease_until_ms = ?, updated_at_ms = ?
           WHERE id = ? AND worker_id = ? AND status = 'running'
           RETURNING cancel_requested_at_ms`,
        )
        .get(nowMs + leaseMs, nowMs, runId, workerId) as { cancel_requested_at_ms: number | null } | undefined;
      return { cancelRequested: row?.cancel_requested_at_ms !== null && row?.cancel_requested_at_ms !== undefined };
    });
  }

  complete(runId: string, workerId: string, result: unknown, nowMs = Date.now()): void {
    this.fdb.runImmediate(() => {
      this.fdb.sqlite
        .prepare(
          `UPDATE task_runs
           SET status = 'succeeded', result_json = ?, lease_until_ms = NULL, updated_at_ms = ?
           WHERE id = ? AND worker_id = ? AND status = 'running'`,
        )
        .run(JSON.stringify(result ?? null), nowMs, runId, workerId);
    });
  }

  markCanceled(runId: string, workerId: string, nowMs = Date.now()): void {
    this.fdb.runImmediate(() => {
      this.fdb.sqlite
        .prepare(
          `UPDATE task_runs
           SET status = 'canceled', lease_until_ms = NULL, updated_at_ms = ?
           WHERE id = ? AND worker_id = ?`,
        )
        .run(nowMs, runId, workerId);
    });
  }

  fail(runId: string, workerId: string, errorMessage: string, nowMs = Date.now()): { retried: boolean } {
    return this.fdb.runImmediate(() => {
      const row = this.fdb.sqlite
        .prepare("SELECT attempt, max_retries FROM task_runs WHERE id = ? AND worker_id = ? AND status = 'running'")
        .get(runId, workerId) as { attempt: number; max_retries: number } | undefined;
      if (!row) return { retried: false };
      if (row.attempt <= row.max_retries) {
        const backoffMs = Math.min(5 * 60_000, 5_000 * 2 ** row.attempt);
        this.fdb.sqlite
          .prepare(
            `UPDATE task_runs
             SET status = 'pending', worker_id = NULL, lease_until_ms = NULL, run_after_ms = ?, last_error = ?, updated_at_ms = ?
             WHERE id = ?`,
          )
          .run(nowMs + backoffMs, errorMessage.slice(0, 2000), nowMs, runId);
        return { retried: true };
      }
      this.fdb.sqlite
        .prepare(
          `UPDATE task_runs
           SET status = 'failed', lease_until_ms = NULL, last_error = ?, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(errorMessage.slice(0, 2000), nowMs, runId);
      return { retried: false };
    });
  }

  reapExpiredLeases(nowMs = Date.now()): { retried: number; failed: number } {
    return this.fdb.runImmediate(() => {
      const expired = this.fdb.sqlite
        .prepare(
          "SELECT id, attempt, max_retries FROM task_runs WHERE status = 'running' AND lease_until_ms IS NOT NULL AND lease_until_ms < ?",
        )
        .all(nowMs) as Array<{ id: string; attempt: number; max_retries: number }>;

      let retried = 0;
      let failed = 0;
      for (const row of expired) {
        if (row.attempt <= row.max_retries) {
          const backoffMs = Math.min(5 * 60_000, 5_000 * 2 ** row.attempt);
          this.fdb.sqlite
            .prepare(
              `UPDATE task_runs
               SET status = 'pending', worker_id = NULL, lease_until_ms = NULL, run_after_ms = ?, last_error = 'lease expired', updated_at_ms = ?
               WHERE id = ?`,
            )
            .run(nowMs + backoffMs, nowMs, row.id);
          retried++;
        } else {
          this.fdb.sqlite
            .prepare(
              `UPDATE task_runs
               SET status = 'failed', lease_until_ms = NULL, last_error = 'lease expired (retries exhausted)', updated_at_ms = ?
               WHERE id = ?`,
            )
            .run(nowMs, row.id);
          failed++;
        }
      }
      return { retried, failed };
    });
  }

  pendingCount(): number {
    const row = this.fdb.sqlite
      .prepare("SELECT COUNT(*) AS c FROM task_runs WHERE status = 'pending'")
      .get() as { c: number };
    return row.c;
  }

  acquireSchedulerLock(name: string, ownerId: string, ttlMs: number, nowMs = Date.now()): boolean {
    return this.fdb.runImmediate(() => {
      const existing = this.fdb.sqlite
        .prepare("SELECT owner_id, lease_until_ms FROM scheduler_locks WHERE name = ?")
        .get(name) as { owner_id: string; lease_until_ms: number } | undefined;
      if (existing && existing.owner_id !== ownerId && existing.lease_until_ms > nowMs) {
        return false;
      }
      this.fdb.sqlite
        .prepare(
          `INSERT INTO scheduler_locks (name, owner_id, lease_until_ms, updated_at_ms)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (name) DO UPDATE SET
             owner_id = excluded.owner_id,
             lease_until_ms = excluded.lease_until_ms,
             updated_at_ms = excluded.updated_at_ms`,
        )
        .run(name, ownerId, nowMs + ttlMs, nowMs);
      return true;
    });
  }

  pruneOldRuns(olderThanMs: number): number {
    return this.fdb.runImmediate(() => {
      const info = this.fdb.sqlite
        .prepare(
          "DELETE FROM task_runs WHERE status IN ('succeeded', 'failed', 'canceled') AND updated_at_ms < ?",
        )
        .run(olderThanMs);
      return Number(info.changes);
    });
  }
}
