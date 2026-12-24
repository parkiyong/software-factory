import type { JobProgress, JobStep, SandboxId, Stage } from "@factory/core";

export const JOB_SIGNAL_EVENT = "factory:job:signal" as const;

export type JobSignalKind =
  | "claimed"
  | "answer"
  | "steer"
  | "stop"
  | "takeover"
  | "handback"
  | "merge"
  | "retry"
  | "webhook"
  | "poll_reply"
  | "poll_stop";

export interface JobSignalPayload {
  jobId: string;
  kind: JobSignalKind;
  atMs: number;
}

export type TaskName =
  | "jobLifecycle"
  | "evaluateJobStep"
  | "executeJobStep"
  | "runTurn"
  | "openPr"
  | "runChecks"
  | "runCommand"
  | "buildBaseSnapshot"
  | "buildWarmSnapshot"
  | "syncRepo"
  | "pollSources"
  | "sweepSandboxes"
  | "chatSync"
  | "connectLogin"
  | "reconcile"
  | "retention";

export type RunStatus = "pending" | "running" | "succeeded" | "failed" | "canceled" | "missing";

export interface TaskContext {
  runId: string;
  taskName: TaskName;
  attempt: number;
  signal: AbortSignal;
}

export interface WorkflowHealthMetrics {
  pendingTasks: number;
  runningTasks: number;
  failedSteps: Array<{
    taskName: string;
    lastError: string | null;
    streak: number;
  }>;
  hatchetDashboardUrl: string | null;
}

export interface WorkflowClient {
  startJobLifecycle(
    jobId: string,
    opts?: { continuation?: number; idempotencyKey?: string },
  ): Promise<{ runId: string; duplicate: boolean }>;
  signalJob(jobId: string, kind: JobSignalKind): Promise<void>;
  triggerTask<T extends Exclude<TaskName, "jobLifecycle">>(
    taskName: T,
    payload: Record<string, unknown>,
    opts?: { idempotencyKey?: string; priority?: 1 | 2 | 3 },
  ): Promise<{ runId: string; duplicate: boolean }>;
  getRunStatus(runId: string): Promise<RunStatus>;
  cancelRun(runId: string): Promise<"canceled" | "cancel_requested" | "over" | "not_found">;
  getHealthMetrics(): Promise<WorkflowHealthMetrics>;
}

export interface EvaluateJobStepInput {
  jobId: string;
  nowMs: number;
}

export interface EvaluateJobStepResult {
  missing: boolean;
  step: JobStep;
  attempt: number;
  stage: Stage;
  sandboxId: SandboxId | null;
  sandboxState: JobProgress["sandboxState"];
}

export type ExecutableJobStep =
  | JobStep
  | {
      kind: "record_turn_dispatched";
      turnId: string;
      runId: string;
      generation: number;
    };

export interface ExecuteJobStepInput {
  jobId: string;
  attempt: number;
  step: ExecutableJobStep;
}

export interface ExecuteJobStepResult {
  turnId?: string;
  generation?: number;
  wakeAfterMs?: number;
}

export interface TaskEnvelope<P = Record<string, unknown>> {
  idempotencyKey: string;
  payload: P;
}

export interface JobLifecycleInput {
  jobId: string;
  continuation: number;
  idempotencyKey: string;
}

export interface JobLifecycleOutput {
  status: "completed" | "continued" | "missing";
  stage?: Stage;
  iterations: number;
}

export interface WorkflowHandlers {
  onLifecycleStarted?: (jobId: string, workflowRunId: string) => Promise<void>;
  evaluateJobStep: (ctx: TaskContext, input: EvaluateJobStepInput) => Promise<EvaluateJobStepResult>;
  executeJobStep: (ctx: TaskContext, input: ExecuteJobStepInput) => Promise<ExecuteJobStepResult>;
  runTurn: (ctx: TaskContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  openPr: (ctx: TaskContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  runChecks: (ctx: TaskContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  runCommand: (ctx: TaskContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  buildBaseSnapshot: (ctx: TaskContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  buildWarmSnapshot: (ctx: TaskContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  syncRepo: (ctx: TaskContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  pollSources: (ctx: TaskContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  sweepSandboxes: (ctx: TaskContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  chatSync: (ctx: TaskContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  connectLogin?: (ctx: TaskContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  reconcile: (ctx: TaskContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  retention: (ctx: TaskContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
}
