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

export async function loadSettings(fdb: FactoryDb): Promise<WorkspaceSettingsRow> {
  const row = await fdb.queryOne<{
    default_harness: string;
    default_model: string | null;
    max_in_flight: number;
    compute_usd_per_hour: string;
  }>("SELECT * FROM workspace_settings WHERE id = 'default'");
  if (!row) {
    return {
      defaultHarness: "claude",
      defaultModel: null,
      maxInFlight: Number(process.env.FACTORY_MAX_CONCURRENT_JOBS ?? 4) || 4,
      computeUsdPerHour: 0.15,
    };
  }
  const computeRate = Number(row.compute_usd_per_hour);
  return {
    defaultHarness: HarnessId.parse(row.default_harness),
    defaultModel: row.default_model,
    maxInFlight: Number(row.max_in_flight),
    computeUsdPerHour: Number.isFinite(computeRate) ? computeRate : 0.15,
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

export async function listRepos(fdb: FactoryDb): Promise<RepoRow[]> {
  const rows = await fdb.query<{
    full_name: string;
    enabled: boolean;
    autonomy: string;
    require_review: boolean;
    default_harness: string | null;
    default_model: string | null;
    max_in_flight: number | null;
    onboarding_status: string;
    onboarding_pr_url: string | null;
    updated_at_ms: string | number;
  }>("SELECT * FROM repos ORDER BY full_name ASC");
  return rows.map((r) => ({
    fullName: RepoFullName.parse(r.full_name),
    enabled: Boolean(r.enabled),
    autonomy: AutonomyMode.parse(r.autonomy),
    requireReview: Boolean(r.require_review),
    defaultHarness: r.default_harness ? HarnessId.parse(r.default_harness) : null,
    defaultModel: r.default_model,
    maxInFlight: r.max_in_flight === null ? null : Number(r.max_in_flight),
    onboardingStatus: r.onboarding_status,
    onboardingPrUrl: r.onboarding_pr_url,
    updatedAtMs: Number(r.updated_at_ms),
  }));
}

export async function getRepo(fdb: FactoryDb, fullName: string): Promise<RepoRow | null> {
  const repos = await listRepos(fdb);
  return repos.find((r) => r.fullName === fullName) ?? null;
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

export async function listBoard(fdb: FactoryDb, nowMs = Date.now()): Promise<BoardCard[]> {
  const rows = await fdb.query<{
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
    stage_at_ms: string | number;
    claimed_at_ms: string | number;
    finished_at_ms: string | number | null;
    driver: string | null;
    driver_since_ms: string | number | null;
    dismissed_item: string | null;
    open_question_json: string | null;
    stop_reason: string | null;
    pr_number: number | null;
    pr_url: string | null;
    ci_state: string;
    checks_json: string | null;
    revert_status: string | null;
    revert_reason: string | null;
  }>("SELECT * FROM jobs WHERE archived_at_ms IS NULL ORDER BY stage_at_ms DESC");

  const turnAgg = new Map<
    string,
    { live: boolean; tokens: number; modelUsd: number | null; unmetered: boolean; unpriced: boolean }
  >();
  const turnRows = await fdb.query<{
    job_id: string;
    status: string;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_write_tokens: number;
    cost_usd: string | null;
  }>(
    "SELECT job_id, status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd FROM turns",
  );
  for (const t of turnRows) {
    const cur = turnAgg.get(t.job_id) ?? {
      live: false,
      tokens: 0,
      modelUsd: null,
      unmetered: false,
      unpriced: false,
    };
    if (t.status === "running" || t.status === "pending") cur.live = true;
    const tok =
      Number(t.input_tokens) +
      Number(t.output_tokens) +
      Number(t.cache_read_tokens) +
      Number(t.cache_write_tokens);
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
  const attemptRows = await fdb.query<{ job_id: string; awake_windows_json: string }>(
    "SELECT job_id, awake_windows_json FROM attempts",
  );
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
        prNumber: Number(r.pr_number),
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
        prNumber: Number(r.pr_number),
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
      stageAtMs: Number(r.stage_at_ms),
      claimedAtMs: Number(r.claimed_at_ms),
      finishedAtMs: r.finished_at_ms === null ? null : Number(r.finished_at_ms),
      live: agg.live,
      ci: (r.ci_state as CiState) ?? "none",
      prNumber: r.pr_number === null ? null : Number(r.pr_number),
      prUrl: r.pr_url,
      checks,
      driver:
        r.driver && r.driver_since_ms !== null
          ? { by: ActorId.parse(r.driver), sinceMs: Number(r.driver_since_ms) }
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

interface RawEventRow extends Record<string, unknown> {
  seq: string | number;
  stream: string;
  version: number;
  idempotency_key: string;
  type: string;
  payload_json: string;
  actor: string | null;
  created_at_ms: string | number;
}

function mapEventRow(row: RawEventRow): StoredEvent {
  return {
    seq: Number(row.seq),
    stream: row.stream,
    version: Number(row.version),
    idempotencyKey: row.idempotency_key,
    type: row.type as StoredEvent["type"],
    payload: JSON.parse(row.payload_json),
    actor: row.actor,
    createdAtMs: Number(row.created_at_ms),
  };
}

export async function listEventsAfter(
  fdb: FactoryDb,
  afterSeq: number,
  limit = 200,
): Promise<StoredEvent[]> {
  const rows = await fdb.query<RawEventRow>(
    "SELECT * FROM events WHERE seq > $1 ORDER BY seq ASC LIMIT $2",
    [afterSeq, limit],
  );
  return rows.map(mapEventRow);
}

export async function listJobEvents(
  fdb: FactoryDb,
  jobId: string,
  afterSeq = 0,
  limit = 500,
): Promise<StoredEvent[]> {
  const turnRows = await fdb.query<{ id: string }>("SELECT id FROM turns WHERE job_id = $1", [jobId]);
  const commandRows = await fdb.query<{ id: string; attempt: number }>(
    "SELECT id, attempt FROM commands WHERE job_id = $1",
    [jobId],
  );
  const attemptRows = await fdb.query<{ attempt: number }>(
    "SELECT attempt FROM attempts WHERE job_id = $1",
    [jobId],
  );
  const allStreams = [
    `job:${jobId}`,
    ...turnRows.map((r) => `turn:${r.id}`),
    ...commandRows.map((r) => `command:${jobId}#${r.attempt}:${r.id}`),
    ...attemptRows.map((r) => `attempt:${jobId}#${r.attempt}`),
  ];

  const rows = await fdb.query<RawEventRow>(
    "SELECT * FROM events WHERE seq > $1 AND stream = ANY($2::text[]) ORDER BY seq ASC LIMIT $3",
    [afterSeq, allStreams, limit],
  );
  return rows.map(mapEventRow);
}

export async function listActivity(fdb: FactoryDb, limit = 100): Promise<StoredEvent[]> {
  const types = [...HUMAN_TYPES];
  const rows = await fdb.query<RawEventRow>(
    "SELECT * FROM events WHERE type = ANY($1::text[]) ORDER BY seq DESC LIMIT $2",
    [types, limit],
  );
  return rows.map(mapEventRow);
}

export async function recordHeartbeat(
  fdb: FactoryDb,
  name: string,
  atMs: number,
  detail: Record<string, unknown>,
): Promise<void> {
  await fdb.query(
    `INSERT INTO heartbeats (name, at_ms, detail_json) VALUES ($1, $2, $3)
     ON CONFLICT (name) DO UPDATE SET
       at_ms = CASE WHEN excluded.at_ms >= heartbeats.at_ms THEN excluded.at_ms ELSE heartbeats.at_ms END,
       detail_json = CASE WHEN excluded.at_ms >= heartbeats.at_ms THEN excluded.detail_json ELSE heartbeats.detail_json END`,
    [name, atMs, JSON.stringify(detail)],
  );
}

export async function listHeartbeats(
  fdb: FactoryDb,
): Promise<Record<string, { atMs: number; detail: Record<string, unknown> }>> {
  const rows = await fdb.query<{
    name: string;
    at_ms: string | number;
    detail_json: string;
  }>("SELECT * FROM heartbeats");
  const out: Record<string, { atMs: number; detail: Record<string, unknown> }> = {};
  for (const r of rows) {
    out[r.name] = {
      atMs: Number(r.at_ms),
      detail: JSON.parse(r.detail_json) as Record<string, unknown>,
    };
  }
  return out;
}

export async function saveSecret(
  fdb: FactoryDb,
  key: string,
  scope: string,
  name: string,
  plaintext: string,
  allowInChecks = false,
): Promise<void> {
  const id = `${scope}:${name}`;
  const sealedValue = seal(key, `secrets.sealed_value:${id}`, plaintext);
  await fdb.query(
    `INSERT INTO secrets (id, scope, name, sealed_value, allow_in_checks, updated_at_ms)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (id) DO UPDATE SET
       sealed_value = excluded.sealed_value,
       allow_in_checks = excluded.allow_in_checks,
       updated_at_ms = excluded.updated_at_ms`,
    [id, scope, name, sealedValue, allowInChecks, Date.now()],
  );
}

export async function listSecretMeta(
  fdb: FactoryDb,
  scope: string,
): Promise<Array<{ name: string; allowInChecks: boolean; updatedAtMs: number }>> {
  const rows = await fdb.query<{
    name: string;
    allow_in_checks: boolean;
    updated_at_ms: string | number;
  }>("SELECT name, allow_in_checks, updated_at_ms FROM secrets WHERE scope = $1 ORDER BY name ASC", [scope]);
  return rows.map((r) => ({
    name: r.name,
    allowInChecks: Boolean(r.allow_in_checks),
    updatedAtMs: Number(r.updated_at_ms),
  }));
}

export async function loadSecrets(
  fdb: FactoryDb,
  ring: KeyRing,
  scope: string,
  opts: { checksOnly?: boolean } = {},
): Promise<Record<string, string>> {
  const sql = opts.checksOnly
    ? "SELECT id, name, sealed_value FROM secrets WHERE scope = $1 AND allow_in_checks = TRUE"
    : "SELECT id, name, sealed_value FROM secrets WHERE scope = $1";
  const rows = await fdb.query<{ id: string; name: string; sealed_value: string }>(sql, [scope]);
  const out: Record<string, string> = {};
  for (const r of rows) {
    out[r.name] = openSealed(ring, `secrets.sealed_value:${r.id}`, r.sealed_value);
  }
  return out;
}

export async function deleteSecret(fdb: FactoryDb, scope: string, name: string): Promise<void> {
  await fdb.query("DELETE FROM secrets WHERE id = $1", [`${scope}:${name}`]);
}

export async function listConnections(fdb: FactoryDb): Promise<
  Array<{
    harness: HarnessId;
    method: string;
    status: string;
    updatedAtMs: number;
  }>
> {
  const rows = await fdb.query<{
    harness: string;
    method: string;
    status: string;
    updated_at_ms: string | number;
  }>("SELECT harness, method, status, updated_at_ms FROM harness_connections ORDER BY harness ASC");
  return rows.map((r) => ({
    harness: HarnessId.parse(r.harness),
    method: r.method,
    status: r.status,
    updatedAtMs: Number(r.updated_at_ms),
  }));
}

export async function saveHarnessConnection(
  fdb: FactoryDb,
  key: string,
  harness: HarnessId,
  method: string,
  credentialPlaintext: string,
): Promise<void> {
  const sealedCredential = seal(key, `harness_connections:${harness}`, credentialPlaintext);
  await fdb.query(
    `INSERT INTO harness_connections (harness, method, sealed_credential, status, updated_at_ms)
     VALUES ($1, $2, $3, 'connected', $4)
     ON CONFLICT (harness) DO UPDATE SET
       method = excluded.method,
       sealed_credential = excluded.sealed_credential,
       status = 'connected',
       updated_at_ms = excluded.updated_at_ms`,
    [harness, method, sealedCredential, Date.now()],
  );
}

export async function loadHarnessCredential(
  fdb: FactoryDb,
  ring: KeyRing,
  harness: HarnessId,
): Promise<{ method: string; credential: string } | null> {
  const row = await fdb.queryOne<{ method: string; sealed_credential: string }>(
    "SELECT method, sealed_credential FROM harness_connections WHERE harness = $1",
    [harness],
  );
  if (!row) return null;
  return {
    method: row.method,
    credential: openSealed(ring, `harness_connections:${harness}`, row.sealed_credential),
  };
}

export async function deleteHarnessConnection(fdb: FactoryDb, harness: HarnessId): Promise<void> {
  await fdb.query("DELETE FROM harness_connections WHERE harness = $1", [harness]);
}

export async function setJobWorkflowRunId(
  fdb: FactoryDb,
  jobId: string,
  workflowRunId: string,
): Promise<void> {
  await fdb.query(
    "UPDATE jobs SET workflow_run_id = $1, updated_at_ms = $2 WHERE id = $3",
    [workflowRunId, Date.now(), jobId],
  );
}

export async function getJobWorkflowRunId(fdb: FactoryDb, jobId: string): Promise<string | null> {
  const row = await fdb.queryOne<{ workflow_run_id: string | null }>(
    "SELECT workflow_run_id FROM jobs WHERE id = $1",
    [jobId],
  );
  return row?.workflow_run_id ?? null;
}

export async function listActiveJobIds(fdb: FactoryDb): Promise<Array<{ id: string; workflowRunId: string | null }>> {
  const rows = await fdb.query<{ id: string; workflow_run_id: string | null }>(
    `SELECT id, workflow_run_id FROM jobs
     WHERE archived_at_ms IS NULL
       AND (stage NOT IN ('merged', 'failed') OR revert_status = 'watching')`,
  );
  return rows.map((r) => ({ id: r.id, workflowRunId: r.workflow_run_id }));
}

export async function isJobPruned(
  fdb: FactoryDb,
  source: string,
  externalId: string,
): Promise<boolean> {
  const row = await fdb.queryOne<{ id: string }>(
    "SELECT id FROM pruned_jobs WHERE source = $1 AND external_id = $2",
    [source, externalId],
  );
  return row !== undefined;
}
