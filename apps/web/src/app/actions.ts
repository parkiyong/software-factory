"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { TeamsChatAdapter } from "@factory/chat";
import {
  AutonomyMode,
  branchNameOf,
  HarnessId,
  JobId,
  RepoFullName,
} from "@factory/core";
import {
  appendEvent,
  deleteHarnessConnection,
  deleteSecret,
  loadSettings,
  saveHarnessConnection,
  saveSecret,
  seal,
} from "@factory/db";
import { sanitizeOperatorHandle } from "@factory/identity";
import { claimJob } from "@factory/sources";
import { z } from "zod";
import { OPERATOR_COOKIE, resolveOperator } from "@/operator";
import { getServices, loadTeamsConfig } from "@/services";

export interface ActionResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

function actorOf(handle: string): string {
  return `operator:${handle}`;
}

export async function createJobAction(raw: {
  submissionId: string;
  repo: string;
  prompt: string;
  harness?: string;
  model?: string | null;
}): Promise<ActionResult<{ jobId: string; jobKey: string }>> {
  const parsed = z
    .object({
      submissionId: z.string().min(1).max(120),
      repo: RepoFullName,
      prompt: z.string().trim().min(1).max(20_000),
      harness: HarnessId.optional(),
      model: z.string().trim().max(120).nullable().optional(),
    })
    .safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid job request" };
  }

  const s = await getServices();
  const { operator } = await resolveOperator();
  const settings = await loadSettings(s.fdb);
  const firstLine = parsed.data.prompt.split("\n")[0]?.trim() ?? parsed.data.prompt;
  const title = firstLine.slice(0, 120) || "Untitled job";
  const countRow = await s.fdb.queryOne<{ c: string | number }>("SELECT COUNT(*) AS c FROM jobs");
  const jobKey = `DASH-${Number(countRow?.c ?? 0) + 1}`;

  const claim = await claimJob(
    s.fdb,
    {
      source: "dashboard",
      externalId: parsed.data.submissionId,
      jobKey,
      repo: parsed.data.repo,
      title,
      description: parsed.data.prompt,
      url: null,
      harnessOverride: parsed.data.harness ?? settings.defaultHarness,
      modelOverride: parsed.data.model ?? settings.defaultModel ?? undefined,
    },
    actorOf(operator.handle),
  );

  if (claim.kind === "refused") {
    return { ok: false, error: "This submission was already pruned." };
  }

  await s.workflows.startJobLifecycle(claim.jobId);
  revalidatePath("/");
  revalidatePath("/jobs");
  return { ok: true, data: { jobId: claim.jobId, jobKey: claim.jobKey } };
}

export async function answerQuestionAction(raw: {
  jobId: string;
  answer: string;
  requestId?: string;
}): Promise<ActionResult> {
  const parsed = z
    .object({
      jobId: JobId,
      answer: z.string().trim().min(1).max(16_000),
      requestId: z.string().optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Answer cannot be empty." };

  const s = await getServices();
  const { operator } = await resolveOperator();
  const reqId = parsed.data.requestId ?? crypto.randomUUID();
  await appendEvent(s.fdb, {
    stream: `job:${parsed.data.jobId}`,
    idempotencyKey: `answer:${parsed.data.jobId}:${reqId}`,
    type: "answer.submitted",
    actor: actorOf(operator.handle),
    payload: { text: parsed.data.answer, via: "dashboard" },
  });
  await s.workflows.signalJob(parsed.data.jobId, "answer");
  revalidatePath("/inbox");
  revalidatePath(`/jobs/${parsed.data.jobId}`);
  return { ok: true };
}

export async function steerJobAction(raw: {
  jobId: string;
  message: string;
  reviewComments?: Array<{ path: string; line: number | null; body: string }>;
  requestId?: string;
}): Promise<ActionResult> {
  const parsed = z
    .object({
      jobId: JobId,
      message: z.string().trim().min(1).max(16_000),
      requestId: z.string().optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Message cannot be empty." };

  const s = await getServices();
  const { operator } = await resolveOperator();
  const reqId = parsed.data.requestId ?? crypto.randomUUID();
  await appendEvent(s.fdb, {
    stream: `job:${parsed.data.jobId}`,
    idempotencyKey: `steer:${parsed.data.jobId}:${reqId}`,
    type: "steer.requested",
    actor: actorOf(operator.handle),
    payload: {
      text: parsed.data.message,
      reviewComments: raw.reviewComments ?? [],
    },
  });
  await s.workflows.signalJob(parsed.data.jobId, "steer");
  revalidatePath(`/jobs/${parsed.data.jobId}`);
  return { ok: true };
}

export async function interruptJobAction(raw: { jobId: string }): Promise<ActionResult> {
  const s = await getServices();
  const { operator } = await resolveOperator();
  const turn = await s.fdb.queryOne<{ id: string }>(
    "SELECT id FROM turns WHERE job_id = $1 AND status IN ('pending','running') ORDER BY n DESC LIMIT 1",
    [raw.jobId],
  );
  if (!turn) return { ok: false, error: "No active turn to interrupt." };
  const reqId = crypto.randomUUID();
  await appendEvent(s.fdb, {
    stream: `job:${raw.jobId}`,
    idempotencyKey: `interrupt:${raw.jobId}:${reqId}`,
    type: "interrupt.requested",
    actor: actorOf(operator.handle),
    payload: { turnId: turn.id },
  });
  revalidatePath(`/jobs/${raw.jobId}`);
  return { ok: true };
}

export async function stopJobAction(raw: { jobId: string; reason?: string }): Promise<ActionResult> {
  const s = await getServices();
  const { operator } = await resolveOperator();
  const job = await s.fdb.queryOne<{ active_attempt: number | string }>(
    "SELECT active_attempt FROM jobs WHERE id = $1",
    [raw.jobId],
  );
  if (!job) return { ok: false, error: "Job not found." };
  const activeAttempt = Number(job.active_attempt);
  await appendEvent(s.fdb, {
    stream: `job:${raw.jobId}`,
    idempotencyKey: `stop-req:${raw.jobId}:${activeAttempt}`,
    type: "job.stopped",
    actor: actorOf(operator.handle),
    payload: { reason: raw.reason?.trim() || "Stopped by operator" },
  });
  const activeTurn = await s.fdb.queryOne<{ run_id: string | null }>(
    "SELECT run_id FROM turns WHERE job_id = $1 AND attempt = $2 AND status IN ('pending','running') ORDER BY n DESC LIMIT 1",
    [raw.jobId, activeAttempt],
  );
  if (activeTurn?.run_id) {
    await s.workflows.cancelRun(activeTurn.run_id).catch(() => {});
  }
  await s.workflows.signalJob(raw.jobId, "stop");
  revalidatePath("/jobs");
  revalidatePath(`/jobs/${raw.jobId}`);
  return { ok: true };
}

export async function takeOverJobAction(raw: {
  jobId: string;
  forced?: boolean;
}): Promise<ActionResult> {
  const s = await getServices();
  const { operator } = await resolveOperator();
  const job = await s.fdb.queryOne<{ driver: string | null }>(
    "SELECT driver FROM jobs WHERE id = $1",
    [raw.jobId],
  );
  if (!job) return { ok: false, error: "Job not found." };
  const actor = actorOf(operator.handle);
  if (job.driver && job.driver !== actor && !raw.forced) {
    return { ok: false, error: `Already taken over by ${job.driver.replace(/^operator:/, "")}.` };
  }
  await appendEvent(s.fdb, {
    stream: `job:${raw.jobId}`,
    idempotencyKey: `takeover:${raw.jobId}:${Date.now()}`,
    type: "job.taken_over",
    actor,
    payload: { forced: Boolean(raw.forced) },
  });
  await s.workflows.signalJob(raw.jobId, "takeover");
  revalidatePath(`/jobs/${raw.jobId}`);
  return { ok: true };
}

export async function handBackJobAction(raw: {
  jobId: string;
  startsTurn?: boolean;
  note?: string;
}): Promise<ActionResult> {
  const s = await getServices();
  const { operator } = await resolveOperator();
  const actor = actorOf(operator.handle);
  const reqId = crypto.randomUUID();
  await appendEvent(s.fdb, {
    stream: `job:${raw.jobId}`,
    idempotencyKey: `handback:${raw.jobId}:${reqId}`,
    type: "job.handed_back",
    actor,
    payload: {
      note: raw.note?.trim() || null,
      startsTurn: Boolean(raw.startsTurn),
    },
  });
  await s.workflows.signalJob(raw.jobId, "handback");
  revalidatePath(`/jobs/${raw.jobId}`);
  return { ok: true };
}

export async function mergeJobAction(raw: { jobId: string }): Promise<ActionResult> {
  const s = await getServices();
  const { operator } = await resolveOperator();
  const reqId = crypto.randomUUID();
  await appendEvent(s.fdb, {
    stream: `job:${raw.jobId}`,
    idempotencyKey: `merge-approve:${raw.jobId}:${reqId}`,
    type: "steer.requested",
    actor: actorOf(operator.handle),
    payload: { text: "Approved for merge by operator.", reviewComments: [] },
  });
  await s.workflows.signalJob(raw.jobId, "merge");
  revalidatePath("/inbox");
  revalidatePath(`/jobs/${raw.jobId}`);
  return { ok: true };
}

export async function requestChangesAction(raw: {
  jobId: string;
  summary: string;
  comments?: Array<{ path: string; line: number; body: string }>;
}): Promise<ActionResult> {
  const summary = raw.summary.trim();
  const comments = raw.comments ?? [];
  if (!summary && comments.length === 0) {
    return { ok: false, error: "Add a review note or inline comment." };
  }
  return steerJobAction({
    jobId: raw.jobId,
    message: summary || "Please address the attached review comments.",
    reviewComments: comments,
  });
}

export async function retryJobAction(raw: { jobId: string; note?: string }): Promise<ActionResult> {
  const s = await getServices();
  const { operator } = await resolveOperator();
  const job = await s.fdb.queryOne<{ key: string; active_attempt: number | string }>(
    "SELECT key, active_attempt FROM jobs WHERE id = $1",
    [raw.jobId],
  );
  if (!job) return { ok: false, error: "Job not found." };
  const nextAttempt = Number(job.active_attempt) + 1;
  await appendEvent(s.fdb, {
    stream: `attempt:${raw.jobId}#${nextAttempt}`,
    idempotencyKey: `retry-req:${raw.jobId}:${nextAttempt}`,
    type: "attempt.opened",
    actor: actorOf(operator.handle),
    payload: {
      jobId: raw.jobId,
      attempt: nextAttempt,
      branch: branchNameOf(job.key, nextAttempt),
      note: raw.note?.trim() || null,
    },
  });
  await s.workflows.signalJob(raw.jobId, "retry");
  revalidatePath("/inbox");
  revalidatePath("/jobs");
  revalidatePath(`/jobs/${raw.jobId}`);
  return { ok: true };
}

export async function dismissInboxItemAction(raw: {
  jobId: string;
  itemKey: string;
}): Promise<ActionResult> {
  const s = await getServices();
  const { operator } = await resolveOperator();
  await appendEvent(s.fdb, {
    stream: `job:${raw.jobId}`,
    idempotencyKey: `dismiss:${raw.jobId}:${raw.itemKey}`,
    type: "job.dismissed",
    actor: actorOf(operator.handle),
    payload: { itemKey: raw.itemKey },
  });
  revalidatePath("/inbox");
  return { ok: true };
}

export async function runCommandAction(raw: {
  jobId: string;
  command: string;
}): Promise<ActionResult<{ commandId: string }>> {
  const parsed = z
    .object({
      jobId: JobId,
      command: z.string().trim().min(1).max(4000),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Command cannot be empty." };

  const s = await getServices();
  const { operator } = await resolveOperator();
  const job = await s.fdb.queryOne<{ active_attempt: number | string }>(
    "SELECT active_attempt FROM jobs WHERE id = $1",
    [parsed.data.jobId],
  );
  if (!job) return { ok: false, error: "Job not found." };
  const activeAttempt = Number(job.active_attempt);
  const commandId = `cmd_${crypto.randomBytes(6).toString("hex")}`;
  await appendEvent(s.fdb, {
    stream: `command:${parsed.data.jobId}#${activeAttempt}:${commandId}`,
    idempotencyKey: `cmd-req:${commandId}`,
    type: "command.requested",
    actor: actorOf(operator.handle),
    payload: {
      jobId: parsed.data.jobId,
      attempt: activeAttempt,
      commandId,
      command: parsed.data.command,
    },
  });
  await s.workflows.triggerTask(
    "runCommand",
    {
      jobId: parsed.data.jobId,
      attempt: activeAttempt,
      commandId,
      command: parsed.data.command,
    },
    { idempotencyKey: `runCommand:${commandId}`, priority: 3 },
  );
  revalidatePath(`/jobs/${parsed.data.jobId}`);
  return { ok: true, data: { commandId } };
}

export async function saveWorkspaceSettingsAction(raw: {
  defaultHarness: string;
  defaultModel?: string | null;
  maxInFlight: number;
  computeUsdPerHour: number;
}): Promise<ActionResult> {
  const parsed = z
    .object({
      defaultHarness: HarnessId,
      defaultModel: z.string().trim().max(120).nullable().optional(),
      maxInFlight: z.number().int().min(1).max(64),
      computeUsdPerHour: z.number().min(0).max(100),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid settings" };

  const s = await getServices();
  const { operator } = await resolveOperator();
  await s.fdb.query(
    `INSERT INTO workspace_settings (id, default_harness, default_model, max_in_flight, compute_usd_per_hour, updated_at_ms)
     VALUES ('default', $1, $2, $3, $4, $5)
     ON CONFLICT (id) DO UPDATE SET
       default_harness = excluded.default_harness,
       default_model = excluded.default_model,
       max_in_flight = excluded.max_in_flight,
       compute_usd_per_hour = excluded.compute_usd_per_hour,
       updated_at_ms = excluded.updated_at_ms`,
    [
      parsed.data.defaultHarness,
      parsed.data.defaultModel ?? null,
      parsed.data.maxInFlight,
      String(parsed.data.computeUsdPerHour),
      Date.now(),
    ],
  );
  await appendEvent(s.fdb, {
    stream: "settings",
    idempotencyKey: `settings:${Date.now()}:${crypto.randomBytes(3).toString("hex")}`,
    type: "settings.changed",
    actor: actorOf(operator.handle),
    payload: {
      defaultHarness: parsed.data.defaultHarness,
      defaultModel: parsed.data.defaultModel ?? null,
      maxInFlight: parsed.data.maxInFlight,
      computeUsdPerHour: parsed.data.computeUsdPerHour,
    },
  });
  revalidatePath("/settings");
  return { ok: true };
}

export async function addRepoAction(raw: { fullName: string }): Promise<ActionResult> {
  const parsed = RepoFullName.safeParse(raw.fullName.trim());
  if (!parsed.success) return { ok: false, error: "Enter repository as owner/repo." };
  const s = await getServices();
  const { operator } = await resolveOperator();
  await s.fdb.query(
    `INSERT INTO repos (full_name, enabled, autonomy, require_review, onboarding_status, updated_at_ms)
     VALUES ($1, TRUE, 'merge_when_confident', FALSE, 'ready', $2)
     ON CONFLICT (full_name) DO UPDATE SET enabled = TRUE, updated_at_ms = excluded.updated_at_ms`,
    [parsed.data, Date.now()],
  );
  await appendEvent(s.fdb, {
    stream: `repo:${parsed.data}`,
    idempotencyKey: `repo-add:${parsed.data}:${Date.now()}`,
    type: "repo.added",
    actor: actorOf(operator.handle),
    payload: { repo: parsed.data },
  });
  revalidatePath("/repos");
  revalidatePath("/");
  return { ok: true };
}

export async function toggleRepoAction(raw: { repo: string; enabled: boolean }): Promise<ActionResult> {
  const s = await getServices();
  const { operator } = await resolveOperator();
  await s.fdb.query("UPDATE repos SET enabled = $1, updated_at_ms = $2 WHERE full_name = $3", [
    raw.enabled,
    Date.now(),
    raw.repo,
  ]);
  await appendEvent(s.fdb, {
    stream: `repo:${raw.repo}`,
    idempotencyKey: `repo-toggle:${raw.repo}:${Date.now()}`,
    type: "repo.enabled_changed",
    actor: actorOf(operator.handle),
    payload: { repo: raw.repo, enabled: raw.enabled },
  });
  revalidatePath("/repos");
  return { ok: true };
}

export async function saveRepoPolicyAction(raw: {
  repo: string;
  autonomy: string;
  requireReview: boolean;
  defaultHarness: string | null;
  defaultModel: string | null;
  maxInFlight: number | null;
}): Promise<ActionResult> {
  const parsed = z
    .object({
      repo: RepoFullName,
      autonomy: AutonomyMode,
      requireReview: z.boolean(),
      defaultHarness: HarnessId.nullable(),
      defaultModel: z.string().trim().max(120).nullable(),
      maxInFlight: z.number().int().min(1).max(32).nullable(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid policy" };

  const s = await getServices();
  const { operator } = await resolveOperator();
  await s.fdb.query(
    `UPDATE repos
     SET autonomy = $1, require_review = $2, default_harness = $3, default_model = $4, max_in_flight = $5, updated_at_ms = $6
     WHERE full_name = $7`,
    [
      parsed.data.autonomy,
      parsed.data.requireReview,
      parsed.data.defaultHarness,
      parsed.data.defaultModel,
      parsed.data.maxInFlight,
      Date.now(),
      parsed.data.repo,
    ],
  );
  await appendEvent(s.fdb, {
    stream: `repo:${parsed.data.repo}`,
    idempotencyKey: `repo-policy:${parsed.data.repo}:${Date.now()}`,
    type: "repo.policy_changed",
    actor: actorOf(operator.handle),
    payload: {
      repo: parsed.data.repo,
      autonomy: parsed.data.autonomy,
      requireReview: parsed.data.requireReview,
      defaultHarness: parsed.data.defaultHarness,
      defaultModel: parsed.data.defaultModel,
      maxInFlight: parsed.data.maxInFlight,
    },
  });
  revalidatePath("/repos");
  return { ok: true };
}

export async function syncRepoAction(raw: { repo: string }): Promise<ActionResult> {
  const s = await getServices();
  await s.workflows.triggerTask(
    "syncRepo",
    { repo: raw.repo },
    { idempotencyKey: `syncRepo:${raw.repo}:${Date.now()}` },
  );
  revalidatePath("/repos");
  return { ok: true };
}

export async function rebuildWarmSnapshotAction(raw: { repo: string }): Promise<ActionResult> {
  const s = await getServices();
  const rr = await s.fdb.queryOne<{ warm_key: string | null }>(
    "SELECT warm_key FROM repo_recipes WHERE repo = $1",
    [raw.repo],
  );
  const warmKey = rr?.warm_key ?? `manual-${Date.now()}`;
  await s.workflows.triggerTask(
    "buildWarmSnapshot",
    { repo: raw.repo, warmKey },
    { idempotencyKey: `warm:${raw.repo}:${Date.now()}` },
  );
  revalidatePath("/repos");
  revalidatePath("/health");
  return { ok: true };
}

export async function rebuildBaseSnapshotAction(): Promise<ActionResult> {
  const s = await getServices();
  await s.workflows.triggerTask("buildBaseSnapshot", {}, { idempotencyKey: `base:${Date.now()}` });
  revalidatePath("/health");
  return { ok: true };
}

export async function saveRepoSecretAction(raw: {
  repo: string;
  name: string;
  value: string;
  allowInChecks: boolean;
}): Promise<ActionResult> {
  const name = raw.name.trim();
  if (!/^[A-Z0-9_]{1,64}$/.test(name)) {
    return { ok: false, error: "Secret name must use A-Z, 0-9, and underscores." };
  }
  if (!raw.value) return { ok: false, error: "Secret value cannot be empty." };
  const s = await getServices();
  const { operator } = await resolveOperator();
  await saveSecret(s.fdb, s.keyRing.current, `repo:${raw.repo}`, name, raw.value, raw.allowInChecks);
  await appendEvent(s.fdb, {
    stream: `repo:${raw.repo}`,
    idempotencyKey: `repo-sec-save:${raw.repo}:${name}:${Date.now()}`,
    type: "repo.secret_saved",
    actor: actorOf(operator.handle),
    payload: { repo: raw.repo, name, allowInChecks: raw.allowInChecks },
  });
  revalidatePath("/repos");
  return { ok: true };
}

export async function deleteRepoSecretAction(raw: { repo: string; name: string }): Promise<ActionResult> {
  const s = await getServices();
  const { operator } = await resolveOperator();
  await deleteSecret(s.fdb, `repo:${raw.repo}`, raw.name);
  await appendEvent(s.fdb, {
    stream: `repo:${raw.repo}`,
    idempotencyKey: `repo-sec-rm:${raw.repo}:${raw.name}:${Date.now()}`,
    type: "repo.secret_removed",
    actor: actorOf(operator.handle),
    payload: { repo: raw.repo, name: raw.name },
  });
  revalidatePath("/repos");
  return { ok: true };
}

export async function connectHarnessAction(raw: {
  harness: string;
  method: "api_key" | "oauth";
  credential: string;
}): Promise<ActionResult> {
  const parsed = z
    .object({
      harness: HarnessId,
      method: z.enum(["api_key", "oauth"]),
      credential: z.string().trim().min(1).max(8000),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Provide a valid credential." };
  const s = await getServices();
  const { operator } = await resolveOperator();
  await saveHarnessConnection(
    s.fdb,
    s.keyRing.current,
    parsed.data.harness,
    parsed.data.method,
    parsed.data.credential,
  );
  await appendEvent(s.fdb, {
    stream: "settings",
    idempotencyKey: `harness-conn:${parsed.data.harness}:${Date.now()}`,
    type: "harness.connected",
    actor: actorOf(operator.handle),
    payload: { harness: parsed.data.harness, method: parsed.data.method },
  });
  revalidatePath("/settings/harnesses");
  revalidatePath("/health");
  revalidatePath("/setup");
  return { ok: true };
}

export async function disconnectHarnessAction(raw: { harness: string }): Promise<ActionResult> {
  const h = HarnessId.safeParse(raw.harness);
  if (!h.success) return { ok: false, error: "Unknown harness." };
  const s = await getServices();
  const { operator } = await resolveOperator();
  await deleteHarnessConnection(s.fdb, h.data);
  await appendEvent(s.fdb, {
    stream: "settings",
    idempotencyKey: `harness-disc:${h.data}:${Date.now()}`,
    type: "harness.disconnected",
    actor: actorOf(operator.handle),
    payload: { harness: h.data },
  });
  revalidatePath("/settings/harnesses");
  revalidatePath("/health");
  return { ok: true };
}

export async function saveGitHubAppAction(raw: {
  appId: number;
  slug: string;
  ownerLogin: string;
  clientId: string;
  installationId?: number | null;
  privateKeyPem: string;
  webhookSecret?: string;
}): Promise<ActionResult> {
  const parsed = z
    .object({
      appId: z.number().int().positive(),
      slug: z.string().trim().min(1).max(120),
      ownerLogin: z.string().trim().min(1).max(120),
      clientId: z.string().trim().min(1).max(120),
      installationId: z.number().int().positive().nullable().optional(),
      privateKeyPem: z.string().trim().min(20),
      webhookSecret: z.string().trim().optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid GitHub App fields." };
  const s = await getServices();
  const { operator } = await resolveOperator();
  const sealedSecrets = seal(
    s.keyRing.current,
    "github_app:default",
    JSON.stringify({
      privateKeyPem: parsed.data.privateKeyPem,
      ...(parsed.data.webhookSecret ? { webhookSecret: parsed.data.webhookSecret } : {}),
    }),
  );
  await s.fdb.query(
    `INSERT INTO github_app (id, app_id, slug, html_url, owner_login, client_id, installation_id, sealed_secrets, created_at_ms)
     VALUES ('default', $1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (id) DO UPDATE SET
       app_id = excluded.app_id,
       slug = excluded.slug,
       html_url = excluded.html_url,
       owner_login = excluded.owner_login,
       client_id = excluded.client_id,
       installation_id = excluded.installation_id,
       sealed_secrets = excluded.sealed_secrets`,
    [
      parsed.data.appId,
      parsed.data.slug,
      `https://github.com/apps/${parsed.data.slug}`,
      parsed.data.ownerLogin,
      parsed.data.clientId,
      parsed.data.installationId ?? null,
      sealedSecrets,
      Date.now(),
    ],
  );
  await appendEvent(s.fdb, {
    stream: "source",
    idempotencyKey: `gh-app:${Date.now()}`,
    type: "source.saved",
    actor: actorOf(operator.handle),
    payload: { kind: "github" },
  });
  revalidatePath("/settings/integrations");
  revalidatePath("/setup");
  return { ok: true };
}

export async function saveTeamsAction(raw: {
  mode: "outbound_webhook" | "bot" | "webhook";
  enabled: boolean;
  webhookUrl?: string;
  botAppId?: string;
  botAppPassword?: string;
  tenantId?: string;
}): Promise<ActionResult> {
  const s = await getServices();
  const { operator } = await resolveOperator();
  const normalizedMode = raw.mode === "bot" ? "bot" : "outbound_webhook";
  const sealedSecrets = seal(
    s.keyRing.current,
    "chat_connections:teams",
    JSON.stringify({ botAppSecret: raw.botAppPassword?.trim() || undefined }),
  );
  await s.fdb.query(
    `INSERT INTO chat_connections (kind, mode, enabled, config_json, sealed_secrets, updated_at_ms)
     VALUES ('teams', $1, $2, $3, $4, $5)
     ON CONFLICT (kind) DO UPDATE SET
       mode = excluded.mode,
       enabled = excluded.enabled,
       config_json = excluded.config_json,
       sealed_secrets = excluded.sealed_secrets,
       updated_at_ms = excluded.updated_at_ms`,
    [
      normalizedMode,
      raw.enabled,
      JSON.stringify({
        webhookUrl: raw.webhookUrl?.trim() || undefined,
        botAppId: raw.botAppId?.trim() || undefined,
      }),
      sealedSecrets,
      Date.now(),
    ],
  );
  await appendEvent(s.fdb, {
    stream: "chat",
    idempotencyKey: `teams:${Date.now()}`,
    type: "chat.saved",
    actor: actorOf(operator.handle),
    payload: { kind: "teams", mode: normalizedMode },
  });
  revalidatePath("/settings/integrations");
  revalidatePath("/setup");
  return { ok: true };
}

export async function testTeamsCardAction(): Promise<ActionResult> {
  const cfg = await loadTeamsConfig();
  if (!cfg) return { ok: false, error: "Microsoft Teams is not configured or disabled." };
  const s = await getServices();
  const adapter = new TeamsChatAdapter(cfg);
  try {
    await adapter.notifyJobEvent({
      jobId: "test",
      jobKey: "SYS-0",
      title: "Software Factory Test Card",
      repo: "internal/health",
      kind: "claimed",
      summary: "Adaptive Card webhook connectivity verified.",
      jobUrl: s.publicUrl,
      inboxUrl: `${s.publicUrl.replace(/\/$/, "")}/inbox`,
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function confirmKeyBackupAction(): Promise<ActionResult> {
  const s = await getServices();
  const { operator } = await resolveOperator();
  await appendEvent(s.fdb, {
    stream: "setup",
    idempotencyKey: "key-backup:confirmed",
    type: "key_backup.confirmed",
    actor: actorOf(operator.handle),
    payload: { confirmedAtMs: Date.now() },
  });
  revalidatePath("/setup");
  revalidatePath("/");
  return { ok: true };
}

export async function setOperatorHandleAction(raw: {
  handle: string;
}): Promise<ActionResult<{ handle: string }>> {
  const cleaned = sanitizeOperatorHandle(raw.handle);
  if (!cleaned) {
    return { ok: false, error: "Use letters, numbers, hyphens, dots, or underscores." };
  }
  const jar = await cookies();
  jar.set(OPERATOR_COOKIE, cleaned, {
    path: "/",
    httpOnly: false,
    sameSite: "lax",
    maxAge: 365 * 24 * 3600,
  });
  revalidatePath("/");
  return { ok: true, data: { handle: cleaned } };
}
