export type TaskName =
  | "advanceJob"
  | "runTurn"
  | "openPr"
  | "runChecks"
  | "runCommand"
  | "buildBaseSnapshot"
  | "buildWarmSnapshot"
  | "syncRepo"
  | "pollSources"
  | "chatSync"
  | "connectLogin"
  | "reconcile"
  | "retention";

export type RunStatus = "pending" | "running" | "succeeded" | "failed" | "canceled" | "missing";

export interface TaskRunRecord {
  id: string;
  taskName: TaskName;
  idempotencyKey: string;
  args: unknown;
  status: Exclude<RunStatus, "missing">;
  attempt: number;
  maxRetries: number;
  timeoutSeconds: number;
  runAfterMs: number;
  workerId: string | null;
  leaseUntilMs: number | null;
  cancelRequestedAtMs: number | null;
  result: unknown;
  lastError: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface StartTaskOptions {
  maxRetries?: number;
  timeoutSeconds?: number;
  runAfterMs?: number;
}

export interface TaskStarter {
  start(taskName: TaskName, args: unknown, idempotencyKey: string, opts?: StartTaskOptions): Promise<{ runId: string; duplicate: boolean }>;
  status(runId: string): Promise<RunStatus>;
  cancel(runId: string): Promise<"canceled" | "cancel_requested" | "over" | "not_found">;
}

export interface TaskContext {
  runId: string;
  taskName: TaskName;
  attempt: number;
  signal: AbortSignal;
}

export type TaskHandler = (ctx: TaskContext, args: unknown) => Promise<unknown>;

export interface TaskPoolConfig {
  name: string;
  taskNames: readonly TaskName[];
  concurrency: number;
}
