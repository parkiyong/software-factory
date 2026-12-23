import {
  ActorId,
  AutonomyMode,
  HarnessId,
  JobId,
  RepoFullName,
  Stage,
  type AttentionItem,
  type BoardCard,
  type CiState,
  type RecipeChecksSummary,
} from "@factory/core";
import { HUMAN_TYPES, type StoredEvent } from "@factory/events";
import type { FactoryDb } from "./client.js";
import { openSealed, seal, type KeyRing } from "./sealed.js";

export interface WorkspaceSettingsRow {
  defaultHarness: HarnessId;
  defaultModel: string | null;
  maxInFlight: number;
  computeUsdPerHour: number;
}

export function loadSettings(fdb: FactoryDb): WorkspaceSettingsRow {
  const row = fdb.sqlite
    .prepare("SELECT * FROM workspace_settings WHERE id = 'default'")
    .get() as
    | {
        default_harness: string;
        default_model: string | null;
        max_in_flight: number;
        compute_usd_per_hour: string;
      }
    | undefined;
  if (!row) {
    return {
      defaultHarness: "claude",
      defaultModel: null,
      maxInFlight: Number(process.env.FACTORY_MAX_CONCURRENT_JOBS ?? 4) || 4,
      computeUsdPerHour: 0.15,
    };
  }
  return {
    defaultHarness: HarnessId.parse(row.default_harness),
    defaultModel: row.default_model,
    maxInFlight: row.max_in_flight,
    computeUsdPerHour: Number(row.compute_usd_per_hour) || 0.15,
  };
}

export interface RepoRow {
  fullName: RepoFullName;
  enabled: boolean;
  autonomy: AutonomyMode;
  requireReview: boolean;
  defaultHarness: HarnessId | null;
  defaultModel: string | null;
  maxInFlight: number | null;
  onboardingStatus: string;
  onboardingPrUrl: string | null;
  updatedAtMs: number;
}

export function listRepos(fdb: FactoryDb): RepoRow[] {
  const rows = fdb.sqlite
    .prepare("SELECT * FROM repos ORDER BY full_name ASC")
    .all() as Array<{
    full_name: string;
    enabled: number;
    autonomy: string;
    require_review: number;
    default_harness: string | null;
    default_model: string | null;
    max_in_flight: number | null;
    onboarding_status: string;
    onboarding_pr_url: string | null;
    updated_at_ms: number;
  }>;
  return rows.map((r) => ({
    fullName: RepoFullName.parse(r.full_name),
    enabled: r.enabled === 1,
    autonomy: AutonomyMode.parse(r.autonomy),
    requireReview: r.require_review === 1,
    defaultHarness: r.default_harness ? HarnessId.parse(r.default_harness) : null,
    defaultModel: r.default_model,
    maxInFlight: r.max_in_flight,
    onboardingStatus: r.onboarding_status,
    onboardingPrUrl: r.onboarding_pr_url,
    updatedAtMs: r.updated_at_ms,
  }));
}

export function getRepo(fdb: FactoryDb, fullName: string): RepoRow | null {
  return listRepos(fdb).find((r) => r.fullName === fullName) ?? null;
}

function awakeSecondsOf(windowsJson: string, nowMs: number): number {
  let totalMs = 0;
  try {
    const windows = JSON.parse(windowsJson) as Array<[number, number | null]>;
    for (const [start, end] of windows) {
      totalMs += Math.max(0, (end ?? nowMs) - start);
    }
  } catch {
    return 0;
  }
  return Math.floor(totalMs / 1000);
}

export function listBoard(fdb: FactoryDb, nowMs = Date.now()): BoardCard[] {
  const rows = fdb.sqlite
    .prepare("SELECT * FROM jobs WHERE archived_at_ms IS NULL ORDER BY stage_at_ms DESC")
    .all() as Array<{
    id: string;
    key: string;
    source: string;
    source_url: string | null;
    repo: string;
    title: string;
    harness: string;
    model: string | null;
    stage: string;
    stage_cause: string | null;
    stage_at_ms: number;
    claimed_at_ms: number;
    finished_at_ms: number | null;
    driver: string | null;
    driver_since_ms: number | null;
    dismissed_item: string | null;
    open_question_json: string | null;
    stop_reason: string | null;
    pr_number: number | null;
    pr_url: string | null;
    ci_state: string;
    checks_json: string | null;
    revert_status: string | null;
    revert_reason: string | null;
  }>;

  const turnAgg = new Map<
    string,
    { live: boolean; tokens: number; modelUsd: number | null; unmetered: boolean; unpriced: boolean }
  >();
  const turnRows = fdb.sqlite
    .prepare("SELECT job_id, status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd FROM turns")
    .all() as Array<{
    job_id: string;
    status: string;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_write_tokens: number;
    cost_usd: string | null;
  }>;
  for (const t of turnRows) {
    const cur = turnAgg.get(t.job_id) ?? {
      live: false,
      tokens: 0,
      modelUsd: null,
      unmetered: false,
      unpriced: false,
    };
    if (t.status === "running" || t.status === "pending") cur.live = true;
    const tok = t.input_tokens + t.output_tokens + t.cache_read_tokens + t.cache_write_tokens;
    cur.tokens += tok;
    if (t.cost_usd !== null) {
      cur.modelUsd = (cur.modelUsd ?? 0) + Number(t.cost_usd);
    } else if (t.status === "finished") {
      if (tok > 0) cur.unpriced = true;
      else cur.unmetered = true;
    }
    turnAgg.set(t.job_id, cur);
  }

  const awakeMap = new Map<string, number>();
  const attemptRows = fdb.sqlite
    .prepare("SELECT job_id, awake_windows_json FROM attempts")
    .all() as Array<{ job_id: string; awake_windows_json: string }>;
  for (const a of attemptRows) {
    awakeMap.set(a.job_id, (awakeMap.get(a.job_id) ?? 0) + awakeSecondsOf(a.awake_windows_json, nowMs));
  }

  return rows.map((r) => {
    const agg = turnAgg.get(r.id) ?? {
      live: false,
      tokens: 0,
      modelUsd: null,
      unmetered: false,
      unpriced: false,
    };
    const stage = Stage.parse(r.stage);
    let attention: AttentionItem | null = null;
    if (r.revert_status === "revert_failed" && r.pr_number !== null) {
      attention = {
        kind: "revert_failed",
        prNumber: r.pr_number,
        reason: r.revert_reason ?? "Automatic revert failed",
      };
    } else if (r.driver) {
      attention = {
        kind: "taken_over",
        by: ActorId.parse(r.driver),
      };
    } else if (stage === "waiting" && r.open_question_json) {
      const q = JSON.parse(r.open_question_json) as { prompt: string; options?: string[] };
      attention = { kind: "question", prompt: q.prompt, options: q.options ?? [] };
    } else if (stage === "failed") {
      attention = {
        kind: "failed",
        reason: r.stop_reason ?? "Job failed",
        stopped: r.stage_cause === "stopped",
      };
    } else if (stage === "pr" && r.pr_number !== null && r.pr_url && r.ci_state === "green") {
      attention = {
        kind: "pr_review",
        prNumber: r.pr_number,
        prUrl: r.pr_url,
        summary: `PR #${r.pr_number} is ready for review`,
      };
    }

    const checks: RecipeChecksSummary | null = r.checks_json
      ? (JSON.parse(r.checks_json) as RecipeChecksSummary)
      : null;

    return {
      id: JobId.parse(r.id),
      key: r.key,
      title: r.title,
      repo: RepoFullName.parse(r.repo),
      source: r.source,
      sourceUrl: r.source_url,
      harness: HarnessId.parse(r.harness),
      model: r.model,
      stage,
      stageCause: (r.stage_cause as BoardCard["stageCause"]) ?? null,
      stageAtMs: r.stage_at_ms,
      claimedAtMs: r.claimed_at_ms,
      finishedAtMs: r.finished_at_ms,
      live: agg.live,
      ci: (r.ci_state as CiState) ?? "none",
      prNumber: r.pr_number,
      prUrl: r.pr_url,
      checks,
      driver:
        r.driver && r.driver_since_ms !== null
          ? { by: ActorId.parse(r.driver), sinceMs: r.driver_since_ms }
          : null,
      attention,
      dismissedItem: r.dismissed_item,
      modelUsd: agg.modelUsd,
      tokens: agg.tokens,
      awakeSeconds: awakeMap.get(r.id) ?? 0,
      hasUnmeteredTurn: agg.unmetered,
      hasUnpricedTurn: agg.unpriced,
    };
  });
}

export function listEventsAfter(fdb: FactoryDb, afterSeq: number, limit = 200): StoredEvent[] {
  const rows = fdb.sqlite
    .prepare("SELECT * FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?")
    .all(afterSeq, limit) as Array<{
    seq: number;
    stream: string;
    version: number;
    idempotency_key: string;
    type: string;
    payload_json: string;
    actor: string | null;
    created_at_ms: number;
  }>;
  return rows.map((row) => ({
    seq: row.seq,
    stream: row.stream,
    version: row.version,
    idempotencyKey: row.idempotency_key,
    type: row.type as StoredEvent["type"],
    payload: JSON.parse(row.payload_json),
    actor: row.actor,
    createdAtMs: row.created_at_ms,
  }));
}

export function listJobEvents(fdb: FactoryDb, jobId: string, afterSeq = 0, limit = 500): StoredEvent[] {
  const turnIds = (
    fdb.sqlite.prepare("SELECT id FROM turns WHERE job_id = ?").all(jobId) as Array<{ id: string }>
  ).map((r) => `turn:${r.id}`);
  const commandIds = (
    fdb.sqlite.prepare("SELECT id, attempt FROM commands WHERE job_id = ?").all(jobId) as Array<{
      id: string;
      attempt: number;
    }>
  ).map((r) => `command:${jobId}#${r.attempt}:${r.id}`);
  const streams = [
    `job:${jobId}`,
    ...turnIds,
    ...commandIds,
  ];
  const attemptNs = (
    fdb.sqlite.prepare("SELECT attempt FROM attempts WHERE job_id = ?").all(jobId) as Array<{
      attempt: number;
    }>
  ).map((r) => `attempt:${jobId}#${r.attempt}`);
  const allStreams = [...streams, ...attemptNs];
  const placeholders = allStreams.map(() => "?").join(",");
  const rows = fdb.sqlite
    .prepare(
      `SELECT * FROM events WHERE seq > ? AND stream IN (${placeholders}) ORDER BY seq ASC LIMIT ?`,
    )
    .all(afterSeq, ...allStreams, limit) as Array<{
    seq: number;
    stream: string;
    version: number;
    idempotency_key: string;
    type: string;
    payload_json: string;
    actor: string | null;
    created_at_ms: number;
  }>;
  return rows.map((row) => ({
    seq: row.seq,
    stream: row.stream,
    version: row.version,
    idempotencyKey: row.idempotency_key,
    type: row.type as StoredEvent["type"],
    payload: JSON.parse(row.payload_json),
    actor: row.actor,
    createdAtMs: row.created_at_ms,
  }));
}

export function listActivity(fdb: FactoryDb, limit = 100): StoredEvent[] {
  const types = [...HUMAN_TYPES];
  const placeholders = types.map(() => "?").join(",");
  const rows = fdb.sqlite
    .prepare(`SELECT * FROM events WHERE type IN (${placeholders}) ORDER BY seq DESC LIMIT ?`)
    .all(...types, limit) as Array<{
    seq: number;
    stream: string;
    version: number;
    idempotency_key: string;
    type: string;
    payload_json: string;
    actor: string | null;
    created_at_ms: number;
  }>;
  return rows.map((row) => ({
    seq: row.seq,
    stream: row.stream,
    version: row.version,
    idempotencyKey: row.idempotency_key,
    type: row.type as StoredEvent["type"],
    payload: JSON.parse(row.payload_json),
    actor: row.actor,
    createdAtMs: row.created_at_ms,
  }));
}

export function recordHeartbeat(
  fdb: FactoryDb,
  name: string,
  atMs: number,
  detail: Record<string, unknown>,
): void {
  fdb.runImmediate(() => {
    fdb.sqlite
      .prepare(
        `INSERT INTO heartbeats (name, at_ms, detail_json) VALUES (?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET
           at_ms = CASE WHEN excluded.at_ms >= heartbeats.at_ms THEN excluded.at_ms ELSE heartbeats.at_ms END,
           detail_json = CASE WHEN excluded.at_ms >= heartbeats.at_ms THEN excluded.detail_json ELSE heartbeats.detail_json END`,
      )
      .run(name, atMs, JSON.stringify(detail));
  });
}

export function listHeartbeats(fdb: FactoryDb): Record<string, { atMs: number; detail: Record<string, unknown> }> {
  const rows = fdb.sqlite.prepare("SELECT * FROM heartbeats").all() as Array<{
    name: string;
    at_ms: number;
    detail_json: string;
  }>;
  const out: Record<string, { atMs: number; detail: Record<string, unknown> }> = {};
  for (const r of rows) {
    out[r.name] = { atMs: r.at_ms, detail: JSON.parse(r.detail_json) as Record<string, unknown> };
  }
  return out;
}

export function saveSecret(
  fdb: FactoryDb,
  key: string,
  scope: string,
  name: string,
  plaintext: string,
  allowInChecks = false,
): void {
  const id = `${scope}:${name}`;
  const sealedValue = seal(key, `secrets.sealed_value:${id}`, plaintext);
  fdb.runImmediate(() => {
    fdb.sqlite
      .prepare(
        `INSERT INTO secrets (id, scope, name, sealed_value, allow_in_checks, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           sealed_value = excluded.sealed_value,
           allow_in_checks = excluded.allow_in_checks,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(id, scope, name, sealedValue, allowInChecks ? 1 : 0, Date.now());
  });
}

export function listSecretMeta(fdb: FactoryDb, scope: string): Array<{ name: string; allowInChecks: boolean; updatedAtMs: number }> {
  const rows = fdb.sqlite
    .prepare("SELECT name, allow_in_checks, updated_at_ms FROM secrets WHERE scope = ? ORDER BY name ASC")
    .all(scope) as Array<{ name: string; allow_in_checks: number; updated_at_ms: number }>;
  return rows.map((r) => ({
    name: r.name,
    allowInChecks: r.allow_in_checks === 1,
    updatedAtMs: r.updated_at_ms,
  }));
}

export function loadSecrets(
  fdb: FactoryDb,
  ring: KeyRing,
  scope: string,
  opts: { checksOnly?: boolean } = {},
): Record<string, string> {
  const sql = opts.checksOnly
    ? "SELECT id, name, sealed_value FROM secrets WHERE scope = ? AND allow_in_checks = 1"
    : "SELECT id, name, sealed_value FROM secrets WHERE scope = ?";
  const rows = fdb.sqlite.prepare(sql).all(scope) as Array<{
    id: string;
    name: string;
    sealed_value: string;
  }>;
  const out: Record<string, string> = {};
  for (const r of rows) {
    out[r.name] = openSealed(ring, `secrets.sealed_value:${r.id}`, r.sealed_value);
  }
  return out;
}

export function deleteSecret(fdb: FactoryDb, scope: string, name: string): void {
  fdb.runImmediate(() => {
    fdb.sqlite.prepare("DELETE FROM secrets WHERE id = ?").run(`${scope}:${name}`);
  });
}

export function listConnections(fdb: FactoryDb): Array<{
  harness: HarnessId;
  method: string;
  status: string;
  updatedAtMs: number;
}> {
  const rows = fdb.sqlite
    .prepare("SELECT harness, method, status, updated_at_ms FROM harness_connections ORDER BY harness ASC")
    .all() as Array<{ harness: string; method: string; status: string; updated_at_ms: number }>;
  return rows.map((r) => ({
    harness: HarnessId.parse(r.harness),
    method: r.method,
    status: r.status,
    updatedAtMs: r.updated_at_ms,
  }));
}

export function saveHarnessConnection(
  fdb: FactoryDb,
  key: string,
  harness: HarnessId,
  method: string,
  credentialPlaintext: string,
): void {
  const sealedCredential = seal(key, `harness_connections:${harness}`, credentialPlaintext);
  fdb.runImmediate(() => {
    fdb.sqlite
      .prepare(
        `INSERT INTO harness_connections (harness, method, sealed_credential, status, updated_at_ms)
         VALUES (?, ?, ?, 'connected', ?)
         ON CONFLICT (harness) DO UPDATE SET
           method = excluded.method,
           sealed_credential = excluded.sealed_credential,
           status = 'connected',
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(harness, method, sealedCredential, Date.now());
  });
}

export function loadHarnessCredential(
  fdb: FactoryDb,
  ring: KeyRing,
  harness: HarnessId,
): { method: string; credential: string } | null {
  const row = fdb.sqlite
    .prepare("SELECT method, sealed_credential FROM harness_connections WHERE harness = ?")
    .get(harness) as { method: string; sealed_credential: string } | undefined;
  if (!row) return null;
  return {
    method: row.method,
    credential: openSealed(ring, `harness_connections:${harness}`, row.sealed_credential),
  };
}

export function deleteHarnessConnection(fdb: FactoryDb, harness: HarnessId): void {
  fdb.runImmediate(() => {
    fdb.sqlite.prepare("DELETE FROM harness_connections WHERE harness = ?").run(harness);
  });
}

export function scheduleJobWake(fdb: FactoryDb, jobId: string, wakeAtMs: number, reason = "hint"): void {
  fdb.runImmediate(() => {
    fdb.sqlite
      .prepare(
        `INSERT INTO job_wakes (job_id, wake_at_ms, reason) VALUES (?, ?, ?)
         ON CONFLICT (job_id) DO UPDATE SET
           wake_at_ms = CASE WHEN excluded.wake_at_ms < job_wakes.wake_at_ms THEN excluded.wake_at_ms ELSE job_wakes.wake_at_ms END,
           reason = excluded.reason`,
      )
      .run(jobId, wakeAtMs, reason);
  });
}

export function claimDueWakes(fdb: FactoryDb, nowMs: number, limit = 38): string[] {
  return fdb.runImmediate(() => {
    const rows = fdb.sqlite
      .prepare(
        `SELECT job_id FROM job_wakes
         WHERE wake_at_ms <= ?
         ORDER BY MAX(wake_at_ms, COALESCE(kicked_at_ms, 0)) ASC
         LIMIT ?`,
      )
      .all(nowMs, limit) as Array<{ job_id: string }>;
    const ids = rows.map((r) => r.job_id);
    for (const id of ids) {
      fdb.sqlite.prepare("UPDATE job_wakes SET kicked_at_ms = ? WHERE job_id = ?").run(nowMs, id);
    }
    return ids;
  });
}

export function isJobPruned(fdb: FactoryDb, source: string, externalId: string): boolean {
  const row = fdb.sqlite
    .prepare("SELECT id FROM pruned_jobs WHERE source = ? AND external_id = ?")
    .get(source, externalId);
  return row !== undefined;
}
