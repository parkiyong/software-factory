import crypto from "node:crypto";
import {
  HatchetClient,
  IdempotencyCollisionError,
  Priority,
  type JsonObject,
} from "@hatchet-dev/typescript-sdk/v1";
import {
  JOB_SIGNAL_EVENT,
  type JobLifecycleInput,
  type JobSignalKind,
  type RunStatus,
  type TaskEnvelope,
  type TaskName,
  type WorkflowClient,
  type WorkflowHealthMetrics,
} from "./types.js";

export interface HatchetClientEnv {
  HATCHET_CLIENT_TOKEN?: string;
  HATCHET_CLIENT_HOST_PORT?: string;
  HATCHET_CLIENT_API_URL?: string;
  HATCHET_CLIENT_TLS_STRATEGY?: string;
  HATCHET_CLIENT_NAMESPACE?: string;
  HATCHET_DASHBOARD_URL?: string;
  [key: string]: string | undefined;
}

export function createHatchetClient(
  env: HatchetClientEnv = process.env,
  overrides?: {
    token?: string;
    hostPort?: string;
    apiUrl?: string;
    namespace?: string;
    tlsStrategy?: "tls" | "mtls" | "none";
  },
): HatchetClient {
  const token = overrides?.token ?? env.HATCHET_CLIENT_TOKEN;
  if (!token) {
    throw new Error(
      "HATCHET_CLIENT_TOKEN is required. Run ./scripts/init-hatchet-token.sh or set HATCHET_CLIENT_TOKEN in .env.",
    );
  }
  const tlsStrategy =
    overrides?.tlsStrategy ??
    ((env.HATCHET_CLIENT_TLS_STRATEGY as "tls" | "mtls" | "none" | undefined) ?? "none");
  const hostPort = overrides?.hostPort ?? env.HATCHET_CLIENT_HOST_PORT ?? "hatchet-lite:7077";
  const apiUrl = overrides?.apiUrl ?? env.HATCHET_CLIENT_API_URL ?? "http://hatchet-lite:8888";
  const namespace = overrides?.namespace ?? env.HATCHET_CLIENT_NAMESPACE ?? "factory_";

  return HatchetClient.init({
    token,
    host_port: hostPort,
    api_url: apiUrl,
    namespace,
    tls_config: {
      tls_strategy: tlsStrategy,
    },
    log_level: "WARN",
  });
}

export function mapHatchetStatus(raw: string | undefined | null): RunStatus {
  switch (String(raw ?? "").toUpperCase()) {
    case "QUEUED":
    case "PENDING":
      return "pending";
    case "RUNNING":
      return "running";
    case "COMPLETED":
    case "SUCCEEDED":
      return "succeeded";
    case "FAILED":
      return "failed";
    case "CANCELLED":
    case "CANCELED":
      return "canceled";
    default:
      return "missing";
  }
}

function toHatchetPriority(priority?: 1 | 2 | 3): Priority | undefined {
  if (priority === 1) return Priority.LOW;
  if (priority === 2) return Priority.MEDIUM;
  if (priority === 3) return Priority.HIGH;
  return undefined;
}

export class HatchetWorkflowClient implements WorkflowClient {
  public readonly dashboardUrl: string | null;

  constructor(
    public readonly hatchet: HatchetClient,
    opts: { dashboardUrl?: string | null } = {},
  ) {
    this.dashboardUrl =
      opts.dashboardUrl !== undefined
        ? opts.dashboardUrl
        : (process.env.HATCHET_DASHBOARD_URL ?? null);
  }

  async startJobLifecycle(
    jobId: string,
    opts: { continuation?: number; idempotencyKey?: string } = {},
  ): Promise<{ runId: string; duplicate: boolean }> {
    const continuation = opts.continuation ?? 0;
    const idempotencyKey = opts.idempotencyKey ?? `job:${jobId}`;
    const input: JobLifecycleInput = {
      jobId,
      continuation,
      idempotencyKey,
    };
    try {
      const ref = await this.hatchet.runNoWait(
        "jobLifecycle",
        input as unknown as Record<string, string | number>,
        {
          additionalMetadata: {
            jobId,
            continuation: String(continuation),
          },
        },
      );
      const runId = await ref.getWorkflowRunId();
      return { runId, duplicate: false };
    } catch (err) {
      if (err instanceof IdempotencyCollisionError) {
        return { runId: err.existingRunExternalId, duplicate: true };
      }
      throw err;
    }
  }

  async signalJob(jobId: string, kind: JobSignalKind): Promise<void> {
    await this.hatchet.events.push(
      JOB_SIGNAL_EVENT,
      {
        jobId,
        kind,
        atMs: Date.now(),
      },
      { scope: jobId },
    );

    // If a job previously terminated (e.g., failed without sandbox) and an operator retries,
    // startJobLifecycle will cleanly spawn a new durable workflow; if one is already active,
    // status-based idempotency returns duplicate:true without starting a second run.
    if (kind === "retry" || kind === "claimed") {
      await this.startJobLifecycle(jobId).catch(() => {});
    }
  }

  async triggerTask<T extends Exclude<TaskName, "jobLifecycle">>(
    taskName: T,
    payload: Record<string, unknown>,
    opts: { idempotencyKey?: string; priority?: 1 | 2 | 3 } = {},
  ): Promise<{ runId: string; duplicate: boolean }> {
    const idempotencyKey = opts.idempotencyKey ?? crypto.randomUUID();
    const envelope: TaskEnvelope<Record<string, unknown>> = {
      idempotencyKey,
      payload,
    };
    try {
      const ref = await this.hatchet.runNoWait(taskName, envelope as unknown as JsonObject, {
        priority: toHatchetPriority(opts.priority),
        additionalMetadata: {
          factory_idempotency_key: idempotencyKey,
        },
      });
      const runId = await ref.getWorkflowRunId();
      return { runId, duplicate: false };
    } catch (err) {
      if (err instanceof IdempotencyCollisionError) {
        return { runId: err.existingRunExternalId, duplicate: true };
      }
      throw err;
    }
  }

  async getRunStatus(runId: string): Promise<RunStatus> {
    try {
      const details = await this.hatchet.runs.getDetails(runId);
      return mapHatchetStatus(details.status);
    } catch {
      try {
        const status = await this.hatchet.runs.get_status(runId);
        return mapHatchetStatus(status);
      } catch {
        return "missing";
      }
    }
  }

  async cancelRun(
    runId: string,
  ): Promise<"canceled" | "cancel_requested" | "over" | "not_found"> {
    let current: RunStatus = "missing";
    const cancelIds = new Set<string>([runId]);
    try {
      const details = await this.hatchet.runs.getDetails(runId);
      current = mapHatchetStatus(details.status);
      for (const t of Object.values(details.taskRuns ?? {})) {
        if (t.externalId) cancelIds.add(t.externalId);
      }
    } catch {
      current = await this.getRunStatus(runId);
    }

    if (current === "missing") return "not_found";
    if (current === "succeeded" || current === "failed" || current === "canceled") {
      return "over";
    }
    await this.hatchet.runs.cancel({ ids: [...cancelIds] });
    return current === "pending" ? "canceled" : "cancel_requested";
  }

  async getHealthMetrics(): Promise<WorkflowHealthMetrics> {
    try {
      const sinceDate = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const counts = await this.hatchet.metrics.getTaskStatusMetrics({
        since: sinceDate.toISOString(),
      });
      const failedList = await this.hatchet.runs.list({
        since: sinceDate,
        statuses: ["FAILED" as never],
        limit: 25,
        onlyTasks: true,
        includePayloads: false,
      });

      const byTask = new Map<string, { lastError: string | null; streak: number }>();
      for (const row of failedList.rows ?? []) {
        const name = row.displayName?.split("-")[0] ?? row.workflowName ?? "task";
        const cur = byTask.get(name) ?? { lastError: null, streak: 0 };
        cur.streak += 1;
        if (!cur.lastError && row.errorMessage) {
          cur.lastError = row.errorMessage;
        }
        byTask.set(name, cur);
      }

      return {
        pendingTasks: Number(counts.queued ?? 0) + Number(counts.running ?? 0),
        runningTasks: Number(counts.running ?? 0),
        failedSteps: [...byTask.entries()].slice(0, 5).map(([taskName, v]) => ({
          taskName,
          lastError: v.lastError,
          streak: v.streak,
        })),
        hatchetDashboardUrl: this.dashboardUrl,
      };
    } catch {
      return {
        pendingTasks: 0,
        runningTasks: 0,
        failedSteps: [],
        hatchetDashboardUrl: this.dashboardUrl,
      };
    }
  }
}
