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
  scheduleJobWake,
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

  const s = getServices();
  const { operator } = await resolveOperator();
  const settings = loadSettings(s.fdb);
  const firstLine = parsed.data.prompt.split("\n")[0]?.trim() ?? parsed.data.prompt;
  const title = firstLine.slice(0, 120) || "Untitled job";
  const countRow = s.fdb.sqlite.prepare("SELECT COUNT(*) AS c FROM jobs").get() as { c: number };
  const jobKey = `DASH-${countRow.c + 1}`;

  const claim = claimJob(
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

  await s.queue.start("advanceJob", { jobId: claim.jobId }, `adv:${claim.jobId}:claim`);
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

  const s = getServices();
  const { operator } = await resolveOperator();
  const reqId = parsed.data.requestId ?? crypto.randomUUID();
  appendEvent(s.fdb, {
    stream: `job:${parsed.data.jobId}`,
    idempotencyKey: `answer:${parsed.data.jobId}:${reqId}`,
    type: "answer.submitted",
    actor: actorOf(operator.handle),
    payload: { text: parsed.data.answer, via: "dashboard" },
  });
  scheduleJobWake(s.fdb, parsed.data.jobId, Date.now(), "answer");
  await s.queue.start("advanceJob", { jobId: parsed.data.jobId }, `adv:${parsed.data.jobId}:ans:${reqId}`);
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

  const s = getServices();
  const { operator } = await resolveOperator();
  const reqId = parsed.data.requestId ?? crypto.randomUUID();
  appendEvent(s.fdb, {
    stream: `job:${parsed.data.jobId}`,
    idempotencyKey: `steer:${parsed.data.jobId}:${reqId}`,
    type: "steer.requested",
    actor: actorOf(operator.handle),
    payload: {
      text: parsed.data.message,
      reviewComments: raw.reviewComments ?? [],
    },
  });
  scheduleJobWake(s.fdb, parsed.data.jobId, Date.now(), "steer");
  await s.queue.start("advanceJob", { jobId: parsed.data.jobId }, `adv:${parsed.data.jobId}:steer:${reqId}`);
  revalidatePath(`/jobs/${parsed.data.jobId}`);
  return { ok: true };
}

export async function interruptJobAction(raw: { jobId: string }): Promise<ActionResult> {
  const s = getServices();
  const { operator } = await resolveOperator();
  const turn = s.fdb.sqlite
    .prepare("SELECT id FROM turns WHERE job_id = ? AND status IN ('pending','running') ORDER BY n DESC LIMIT 1")
    .get(raw.jobId) as { id: string } | undefined;
  if (!turn) return { ok: false, error: "No active turn to interrupt." };
  const reqId = crypto.randomUUID();
  appendEvent(s.fdb, {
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
  const s = getServices();
  const { operator } = await resolveOperator();
  const job = s.fdb.sqlite.prepare("SELECT active_attempt FROM jobs WHERE id = ?").get(raw.jobId) as
    | { active_attempt: number }
    | undefined;
  if (!job) return { ok: false, error: "Job not found." };
  appendEvent(s.fdb, {
    stream: `job:${raw.jobId}`,
    idempotencyKey: `stop-req:${raw.jobId}:${job.active_attempt}`,
    type: "job.stopped",
    actor: actorOf(operator.handle),
    payload: { reason: raw.reason?.trim() || "Stopped by operator" },
  });
  scheduleJobWake(s.fdb, raw.jobId, Date.now(), "stop");
  await s.queue.start("advanceJob", { jobId: raw.jobId }, `adv:${raw.jobId}:stop:${job.active_attempt}`);
  revalidatePath("/jobs");
  revalidatePath(`/jobs/${raw.jobId}`);
  return { ok: true };
}

export async function takeOverJobAction(raw: { jobId: string; forced?: boolean }): Promise<ActionResult> {
  const s = getServices();
  const { operator } = await resolveOperator();
  const job = s.fdb.sqlite.prepare("SELECT driver FROM jobs WHERE id = ?").get(raw.jobId) as
    | { driver: string | null }
    | undefined;
  if (!job) return { ok: false, error: "Job not found." };
  const actor = actorOf(operator.handle);
  if (job.driver && job.driver !== actor && !raw.forced) {
    return { ok: false, error: `Already taken over by ${job.driver.replace(/^operator:/, "")}.` };
  }
  appendEvent(s.fdb, {
    stream: `job:${raw.jobId}`,
    idempotencyKey: `takeover:${raw.jobId}:${Date.now()}`,
    type: "job.taken_over",
    actor,
    payload: { forced: Boolean(raw.forced) },
  });
  revalidatePath(`/jobs/${raw.jobId}`);
  return { ok: true };
}

export async function handBackJobAction(raw: {
  jobId: string;
  startsTurn?: boolean;
  note?: string;
}): Promise<ActionResult> {
  const s = getServices();
  const { operator } = await resolveOperator();
  const actor = actorOf(operator.handle);
  const reqId = crypto.randomUUID();
  appendEvent(s.fdb, {
    stream: `job:${raw.jobId}`,
    idempotencyKey: `handback:${raw.jobId}:${reqId}`,
    type: "job.handed_back",
    actor,
    payload: {
      note: raw.note?.trim() || null,
      startsTurn: Boolean(raw.startsTurn),
    },
  });
  if (raw.startsTurn) {
    scheduleJobWake(s.fdb, raw.jobId, Date.now(), "handback");
    await s.queue.start("advanceJob", { jobId: raw.jobId }, `adv:${raw.jobId}:hb:${reqId}`);
  }
  revalidatePath(`/jobs/${raw.jobId}`);
  return { ok: true };
}

export async function mergeJobAction(raw: { jobId: string }): Promise<ActionResult> {
  const s = getServices();
  const { operator } = await resolveOperator();
  const reqId = crypto.randomUUID();
  appendEvent(s.fdb, {
    stream: `job:${raw.jobId}`,
    idempotencyKey: `merge-approve:${raw.jobId}:${reqId}`,
    type: "steer.requested",
    actor: actorOf(operator.handle),
    payload: { text: "Approved for merge by operator.", reviewComments: [] },
  });
  scheduleJobWake(s.fdb, raw.jobId, Date.now(), "operator_merge");
  await s.queue.start("advanceJob", { jobId: raw.jobId }, `adv:${raw.jobId}:merge:${reqId}`);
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
  const s = getServices();
  const { operator } = await resolveOperator();
  const job = s.fdb.sqlite.prepare("SELECT key, active_attempt FROM jobs WHERE id = ?").get(raw.jobId) as
    | { key: string; active_attempt: number }
    | undefined;
  if (!job) return { ok: false, error: "Job not found." };
  const nextAttempt = job.active_attempt + 1;
  appendEvent(s.fdb, {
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
  scheduleJobWake(s.fdb, raw.jobId, Date.now(), "retry");
  await s.queue.start("advanceJob", { jobId: raw.jobId }, `adv:${raw.jobId}:retry:${nextAttempt}`);
  revalidatePath("/inbox");
  revalidatePath("/jobs");
  revalidatePath(`/jobs/${raw.jobId}`);
  return { ok: true };
}

export async function dismissInboxItemAction(raw: { jobId: string; itemKey: string }): Promise<ActionResult> {
  const s = getServices();
  const { operator } = await resolveOperator();
  appendEvent(s.fdb, {
    stream: `job:${raw.jobId}`,
    idempotencyKey: `dismiss:${raw.jobId}:${raw.itemKey}`,
    type: "job.dismissed",
    actor: actorOf(operator.handle),
    payload: { itemKey: raw.itemKey },
  });
  revalidatePath("/inbox");
  return { ok: true };
}

export async function runCommandAction(raw: { jobId: string; command: string }): Promise<ActionResult<{ commandId: string }>> {
  const parsed = z
    .object({
      jobId: JobId,
      command: z.string().trim().min(1).max(4000),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Command cannot be empty." };

  const s = getServices();
  const { operator } = await resolveOperator();
  const job = s.fdb.sqlite.prepare("SELECT active_attempt FROM jobs WHERE id = ?").get(parsed.data.jobId) as
    | { active_attempt: number }
    | undefined;
  if (!job) return { ok: false, error: "Job not found." };
  const commandId = `cmd_${crypto.randomBytes(6).toString("hex")}`;
  appendEvent(s.fdb, {
    stream: `command:${parsed.data.jobId}#${job.active_attempt}:${commandId}`,
    idempotencyKey: `cmd-req:${commandId}`,
    type: "command.requested",
    actor: actorOf(operator.handle),
    payload: {
      jobId: parsed.data.jobId,
      attempt: job.active_attempt,
      commandId,
      command: parsed.data.command,
    },
  });
  await s.queue.start(
    "runCommand",
    {
      jobId: parsed.data.jobId,
      attempt: job.active_attempt,
      commandId,
      command: parsed.data.command,
    },
    `runCommand:${commandId}`,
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

  const s = getServices();
  const { operator } = await resolveOperator();
  s.fdb.runImmediate(() => {
    s.fdb.sqlite
      .prepare(
        `INSERT INTO workspace_settings (id, default_harness, default_model, max_in_flight, compute_usd_per_hour, updated_at_ms)
         VALUES ('default', ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           default_harness = excluded.default_harness,
           default_model = excluded.default_model,
           max_in_flight = excluded.max_in_flight,
           compute_usd_per_hour = excluded.compute_usd_per_hour,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        parsed.data.defaultHarness,
        parsed.data.defaultModel ?? null,
        parsed.data.maxInFlight,
        String(parsed.data.computeUsdPerHour),
        Date.now(),
      );
  });
  appendEvent(s.fdb, {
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
  const s = getServices();
  const { operator } = await resolveOperator();
  s.fdb.runImmediate(() => {
    s.fdb.sqlite
      .prepare(
        `INSERT INTO repos (full_name, enabled, autonomy, require_review, onboarding_status, updated_at_ms)
         VALUES (?, 1, 'merge_when_confident', 0, 'ready', ?)
         ON CONFLICT (full_name) DO UPDATE SET enabled = 1, updated_at_ms = excluded.updated_at_ms`,
      )
      .run(parsed.data, Date.now());
  });
  appendEvent(s.fdb, {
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
  const s = getServices();
  const { operator } = await resolveOperator();
  s.fdb.runImmediate(() => {
    s.fdb.sqlite
      .prepare("UPDATE repos SET enabled = ?, updated_at_ms = ? WHERE full_name = ?")
      .run(raw.enabled ? 1 : 0, Date.now(), raw.repo);
  });
  appendEvent(s.fdb, {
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

  const s = getServices();
  const { operator } = await resolveOperator();
  s.fdb.runImmediate(() => {
    s.fdb.sqlite
      .prepare(
        `UPDATE repos SET autonomy = ?, require_review = ?, default_harness = ?, default_model = ?, max_in_flight = ?, updated_at_ms = ?
         WHERE full_name = ?`,
      )
      .run(
        parsed.data.autonomy,
        parsed.data.requireReview ? 1 : 0,
        parsed.data.defaultHarness,
        parsed.data.defaultModel,
        parsed.data.maxInFlight,
        Date.now(),
        parsed.data.repo,
      );
  });
  appendEvent(s.fdb, {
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
  const s = getServices();
  await s.queue.start("syncRepo", { repo: raw.repo }, `syncRepo:${raw.repo}:${Date.now()}`);
  revalidatePath("/repos");
  return { ok: true };
}

export async function rebuildWarmSnapshotAction(raw: { repo: string }): Promise<ActionResult> {
  const s = getServices();
  const rr = s.fdb.sqlite
    .prepare("SELECT warm_key FROM repo_recipes WHERE repo = ?")
    .get(raw.repo) as { warm_key: string | null } | undefined;
  const warmKey = rr?.warm_key ?? `manual-${Date.now()}`;
  await s.queue.start("buildWarmSnapshot", { repo: raw.repo, warmKey }, `warm:${raw.repo}:${Date.now()}`);
  revalidatePath("/repos");
  revalidatePath("/health");
  return { ok: true };
}

export async function rebuildBaseSnapshotAction(): Promise<ActionResult> {
  const s = getServices();
  await s.queue.start("buildBaseSnapshot", {}, `base:${Date.now()}`);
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
  const s = getServices();
  const { operator } = await resolveOperator();
  saveSecret(s.fdb, s.keyRing.current, `repo:${raw.repo}`, name, raw.value, raw.allowInChecks);
  appendEvent(s.fdb, {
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
  const s = getServices();
  const { operator } = await resolveOperator();
  deleteSecret(s.fdb, `repo:${raw.repo}`, raw.name);
  appendEvent(s.fdb, {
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
  const s = getServices();
  const { operator } = await resolveOperator();
  saveHarnessConnection(s.fdb, s.keyRing.current, parsed.data.harness, parsed.data.method, parsed.data.credential);
  appendEvent(s.fdb, {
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
  const s = getServices();
  const { operator } = await resolveOperator();
  deleteHarnessConnection(s.fdb, h.data);
  appendEvent(s.fdb, {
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
  const s = getServices();
  const { operator } = await resolveOperator();
  const sealedSecrets = seal(
    s.keyRing.current,
    "github_app:default",
    JSON.stringify({
      privateKeyPem: parsed.data.privateKeyPem,
      ...(parsed.data.webhookSecret ? { webhookSecret: parsed.data.webhookSecret } : {}),
    }),
  );
  s.fdb.runImmediate(() => {
    s.fdb.sqlite
      .prepare(
        `INSERT INTO github_app (id, app_id, slug, html_url, owner_login, client_id, installation_id, sealed_secrets, created_at_ms)
         VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           app_id = excluded.app_id,
           slug = excluded.slug,
           html_url = excluded.html_url,
           owner_login = excluded.owner_login,
           client_id = excluded.client_id,
           installation_id = excluded.installation_id,
           sealed_secrets = excluded.sealed_secrets`,
      )
      .run(
        parsed.data.appId,
        parsed.data.slug,
        `https://github.com/apps/${parsed.data.slug}`,
        parsed.data.ownerLogin,
        parsed.data.clientId,
        parsed.data.installationId ?? null,
        sealedSecrets,
        Date.now(),
      );
  });
  appendEvent(s.fdb, {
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
  const s = getServices();
  const { operator } = await resolveOperator();
  const normalizedMode = raw.mode === "bot" ? "bot" : "outbound_webhook";
  const sealedSecrets = seal(
    s.keyRing.current,
    "chat_connections:teams",
    JSON.stringify({ botAppSecret: raw.botAppPassword?.trim() || undefined }),
  );
  s.fdb.runImmediate(() => {
    s.fdb.sqlite
      .prepare(
        `INSERT INTO chat_connections (kind, mode, enabled, config_json, sealed_secrets, updated_at_ms)
         VALUES ('teams', ?, ?, ?, ?, ?)
         ON CONFLICT (kind) DO UPDATE SET
           mode = excluded.mode,
           enabled = excluded.enabled,
           config_json = excluded.config_json,
           sealed_secrets = excluded.sealed_secrets,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(
        normalizedMode,
        raw.enabled ? 1 : 0,
        JSON.stringify({
          webhookUrl: raw.webhookUrl?.trim() || undefined,
          botAppId: raw.botAppId?.trim() || undefined,
        }),
        sealedSecrets,
        Date.now(),
      );
  });
  appendEvent(s.fdb, {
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
  const cfg = loadTeamsConfig();
  if (!cfg) return { ok: false, error: "Microsoft Teams is not configured or disabled." };
  const adapter = new TeamsChatAdapter(cfg);
  try {
    await adapter.notifyJobEvent({
      jobId: "test",
      jobKey: "SYS-0",
      title: "Software Factory Test Card",
      repo: "internal/health",
      kind: "claimed",
      summary: "Adaptive Card webhook connectivity verified.",
      jobUrl: getServices().publicUrl,
      inboxUrl: `${getServices().publicUrl.replace(/\/$/, "")}/inbox`,
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function confirmKeyBackupAction(): Promise<ActionResult> {
  const s = getServices();
  const { operator } = await resolveOperator();
  appendEvent(s.fdb, {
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

export async function setOperatorHandleAction(raw: { handle: string }): Promise<ActionResult<{ handle: string }>> {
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
  revalidatePath("/settings/operator");
  return { ok: true, data: { handle: cleaned } };
}
