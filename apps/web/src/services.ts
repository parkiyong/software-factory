import fs from "node:fs";
import path from "node:path";
import type { TeamsConfig } from "@factory/chat";
import {
  computeUsd,
  HarnessId,
  healthOf,
  type HealthCheckResult,
  type HealthReadings,
  type HealthSection,
  type SetupStep,
  type SpendPeriod,
} from "@factory/core";
import {
  runMigrations,
  keyRingFromEnv,
  latestEventSeq,
  listConnections,
  listHeartbeats,
  listJobEvents,
  listRepos,
  loadSettings,
  openDatabase,
  openSealed,
  setOnCommitHook,
  type FactoryDb,
  type KeyRing,
} from "@factory/db";
import type { StoredEvent } from "@factory/events";
import { GitHubAppAdapter } from "@factory/git-host";
import { SqliteTaskQueue } from "@factory/queue";

export class EventHub {
  private readonly listeners = new Set<(seq: number) => void>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private lastSeq = 0;

  constructor(private readonly fdb: FactoryDb) {
    try {
      this.lastSeq = latestEventSeq(fdb);
    } catch {
      this.lastSeq = 0;
    }
  }

  subscribe(fn: (seq: number) => void): () => void {
    this.listeners.add(fn);
    if (!this.pollTimer) {
      this.pollTimer = setInterval(() => this.check(), 500);
      this.pollTimer.unref?.();
    }
    return () => {
      this.listeners.delete(fn);
      if (this.listeners.size === 0 && this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
    };
  }

  notify(seq?: number): void {
    const cur = seq ?? this.safeLatestSeq();
    if (cur > this.lastSeq) {
      this.lastSeq = cur;
      for (const fn of this.listeners) {
        try {
          fn(cur);
        } catch {
          // Listener errors must not break broadcast.
        }
      }
    } else if (seq === undefined) {
      for (const fn of this.listeners) {
        try {
          fn(this.lastSeq);
        } catch {
          // ignore
        }
      }
    }
  }

  private check(): void {
    const cur = this.safeLatestSeq();
    if (cur > this.lastSeq) {
      this.lastSeq = cur;
      for (const fn of this.listeners) {
        try {
          fn(cur);
        } catch {
          // ignore
        }
      }
    }
  }

  private safeLatestSeq(): number {
    try {
      return latestEventSeq(this.fdb);
    } catch {
      return this.lastSeq;
    }
  }
}

export interface WebServices {
  fdb: FactoryDb;
  queue: SqliteTaskQueue;
  keyRing: KeyRing;
  hub: EventHub;
  workerUrl: string;
  rpcSecret: string;
  publicUrl: string;
  databasePath: string;
  minDiskFreePct: number;
  maxConcurrentJobs: number;
  retentionDays: number;
  trustProxyHeaders: boolean;
}

declare global {
  var __factoryWebServices: WebServices | undefined;
}

function pingWorker(workerUrl: string, rpcSecret: string, pathname: string, body?: unknown): void {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (rpcSecret) headers.authorization = `Bearer ${rpcSecret}`;
  void fetch(`${workerUrl.replace(/\/$/, "")}${pathname}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(3000),
  }).catch(() => {
    // Worker polls SQLite every 1 s as fallback.
  });
}

export function getServices(): WebServices {
  if (globalThis.__factoryWebServices) {
    return globalThis.__factoryWebServices;
  }
  const databasePath = path.resolve(/*turbopackIgnore: true*/ process.env.DATABASE_PATH ?? "/data/factory.db");
  fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(databasePath), { recursive: true });
  const fdb = openDatabase(databasePath);
  const migrationsCandidate = path.resolve(/*turbopackIgnore: true*/ process.cwd(), "packages/db/drizzle");
  const migrationsAlt = path.resolve(/*turbopackIgnore: true*/ process.cwd(), "../../packages/db/drizzle");
  runMigrations(fdb, fs.existsSync(/*turbopackIgnore: true*/ migrationsCandidate) ? migrationsCandidate : migrationsAlt);
  const keyRing = keyRingFromEnv();
  const hub = new EventHub(fdb);
  const workerUrl = process.env.WORKER_INTERNAL_URL ?? "http://worker:4000";
  const rpcSecret = process.env.INTERNAL_RPC_SECRET ?? "";
  const publicUrl = process.env.FACTORY_PUBLIC_URL ?? "http://localhost:3000";
  const minDiskFreePct = Number(process.env.FACTORY_MIN_DISK_FREE_PCT ?? 15) || 15;
  const maxConcurrentJobs = Number(process.env.FACTORY_MAX_CONCURRENT_JOBS ?? 4) || 4;
  const retentionDays = Number(process.env.FACTORY_RETENTION_DAYS ?? 90) || 90;
  const trustProxyHeaders = process.env.FACTORY_TRUST_PROXY_HEADERS === "true";

  setOnCommitHook((events) => {
    hub.notify(events.at(-1)?.seq);
  });

  const queue = new SqliteTaskQueue(fdb, {
    onEnqueued: () => pingWorker(workerUrl, rpcSecret, "/internal/task-ping"),
    onCancelRequested: (runId) => pingWorker(workerUrl, rpcSecret, "/internal/task-cancel", { runId }),
  });

  const services: WebServices = {
    fdb,
    queue,
    keyRing,
    hub,
    workerUrl,
    rpcSecret,
    publicUrl,
    databasePath,
    minDiskFreePct,
    maxConcurrentJobs,
    retentionDays,
    trustProxyHeaders,
  };
  globalThis.__factoryWebServices = services;
  return services;
}

export interface LensResponse {
  ok: boolean;
  value?: unknown;
  readAtMs?: number;
  refusal?: string;
  detail?: string;
  status: number;
}

export async function fetchLens(
  jobId: string,
  kind: "diff" | "tree" | "file",
  params: { path?: string; base?: string } = {},
): Promise<LensResponse> {
  const s = getServices();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (s.rpcSecret) headers.authorization = `Bearer ${s.rpcSecret}`;
  try {
    const res = await fetch(`${s.workerUrl.replace(/\/$/, "")}/internal/lens`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jobId, kind, ...params }),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    const json = (await res.json()) as Record<string, unknown>;
    return {
      ok: Boolean(json.ok),
      value: json.value,
      readAtMs: typeof json.readAtMs === "number" ? json.readAtMs : undefined,
      refusal: typeof json.refusal === "string" ? json.refusal : undefined,
      detail: typeof json.detail === "string" ? json.detail : undefined,
      status: res.status,
    };
  } catch (err) {
    return {
      ok: false,
      refusal: "worker_unreachable",
      detail: err instanceof Error ? err.message : "Worker service is unreachable.",
      status: 502,
    };
  }
}

export function loadGitHubAdapter(): GitHubAppAdapter | null {
  const s = getServices();
  const row = s.fdb.sqlite
    .prepare("SELECT app_id, installation_id, sealed_secrets FROM github_app WHERE id = 'default'")
    .get() as { app_id: number; installation_id: number | null; sealed_secrets: string } | undefined;
  if (!row) return null;
  try {
    const secrets = JSON.parse(openSealed(s.keyRing, "github_app:default", row.sealed_secrets)) as {
      privateKeyPem: string;
      webhookSecret?: string;
    };
    return new GitHubAppAdapter({
      appId: row.app_id,
      privateKeyPem: secrets.privateKeyPem,
      installationId: row.installation_id ?? 0,
      webhookSecret: secrets.webhookSecret,
    });
  } catch {
    return null;
  }
}

export function loadGitHubMeta(): {
  configured: boolean;
  appId: number | null;
  slug: string | null;
  ownerLogin: string | null;
  installationId: number | null;
  htmlUrl: string | null;
  lastPollAtMs: number | null;
} {
  const s = getServices();
  const row = s.fdb.sqlite
    .prepare("SELECT app_id, slug, owner_login, installation_id, html_url FROM github_app WHERE id = 'default'")
    .get() as
    | { app_id: number; slug: string; owner_login: string; installation_id: number | null; html_url: string }
    | undefined;
  const srcRow = s.fdb.sqlite
    .prepare("SELECT last_poll_at_ms FROM source_connections WHERE kind = 'github'")
    .get() as { last_poll_at_ms: number | null } | undefined;
  if (!row) {
    return {
      configured: false,
      appId: null,
      slug: null,
      ownerLogin: null,
      installationId: null,
      htmlUrl: null,
      lastPollAtMs: srcRow?.last_poll_at_ms ?? null,
    };
  }
  return {
    configured: true,
    appId: row.app_id,
    slug: row.slug,
    ownerLogin: row.owner_login,
    installationId: row.installation_id,
    htmlUrl: row.html_url,
    lastPollAtMs: srcRow?.last_poll_at_ms ?? null,
  };
}

export function loadTeamsMeta(): {
  configured: boolean;
  enabled: boolean;
  mode: string;
  hasWebhook: boolean;
  hasBot: boolean;
} {
  const s = getServices();
  const row = s.fdb.sqlite
    .prepare("SELECT mode, enabled, config_json FROM chat_connections WHERE kind = 'teams'")
    .get() as { mode: string; enabled: number; config_json: string } | undefined;
  if (!row) {
    return { configured: false, enabled: false, mode: "webhook", hasWebhook: false, hasBot: false };
  }
  const cfg = JSON.parse(row.config_json) as Partial<TeamsConfig>;
  return {
    configured: true,
    enabled: row.enabled === 1,
    mode: row.mode,
    hasWebhook: Boolean(cfg.webhookUrl),
    hasBot: Boolean(cfg.botAppId),
  };
}

export function loadTeamsConfig(): TeamsConfig | null {
  const s = getServices();
  const row = s.fdb.sqlite
    .prepare("SELECT mode, enabled, config_json, sealed_secrets FROM chat_connections WHERE kind = 'teams'")
    .get() as { mode: string; enabled: number; config_json: string; sealed_secrets: string } | undefined;
  if (!row || row.enabled !== 1) return null;
  try {
    const cfg = JSON.parse(row.config_json) as { webhookUrl?: string; botAppId?: string; serviceUrl?: string; conversationId?: string };
    const sec = JSON.parse(openSealed(s.keyRing, "chat_connections:teams", row.sealed_secrets)) as {
      botAppSecret?: string;
      botAppPassword?: string;
    };
    return {
      mode: row.mode === "bot" ? "bot" : "outbound_webhook",
      webhookUrl: cfg.webhookUrl,
      botAppId: cfg.botAppId,
      botAppSecret: sec.botAppSecret ?? sec.botAppPassword,
      serviceUrl: cfg.serviceUrl,
      conversationId: cfg.conversationId,
    };
  } catch {
    return null;
  }
}

export function loadSetupSteps(): SetupStep[] {
  const s = getServices();
  const keyConfirmed =
    s.fdb.sqlite.prepare("SELECT 1 FROM events WHERE type = 'key_backup.confirmed' LIMIT 1").get() !== undefined;
  const gh = loadGitHubMeta();
  const harnesses = listConnections(s.fdb);
  const teams = loadTeamsMeta();
  const repos = listRepos(s.fdb).filter((r) => r.enabled);
  const jobsCount = (s.fdb.sqlite.prepare("SELECT COUNT(*) AS c FROM jobs").get() as { c: number }).c;

  return [
    {
      id: "encryption_key",
      label: "Back up encryption key",
      description: "Confirm FACTORY_ENCRYPTION_KEY is stored safely offline.",
      href: "/setup/encryption-key",
      done: keyConfirmed,
    },
    {
      id: "github_app",
      label: "Connect GitHub App",
      description: "Authorize repositories and pull request automation.",
      href: "/setup/github-app",
      done: gh.configured,
    },
    {
      id: "harness",
      label: "Connect a coding harness",
      description: "Enable Claude Code, OpenCode, Antigravity, or Cursor CLI.",
      href: "/settings/harnesses",
      done: harnesses.length > 0,
    },
    {
      id: "teams",
      label: "Connect Microsoft Teams",
      description: "Optional Adaptive Card notifications and interactive actions.",
      href: "/setup/teams",
      done: teams.configured && teams.enabled,
      optional: true,
    },
    {
      id: "repository",
      label: "Enable a repository",
      description: "Add a repository so jobs can open pull requests.",
      href: "/repos",
      done: repos.length > 0,
    },
    {
      id: "first_job",
      label: "Start your first job",
      description: "Queue a task from Home or GitHub Issues.",
      href: "/",
      done: jobsCount > 0,
    },
  ];
}

export interface JobDetailData {
  id: string;
  key: string;
  source: string;
  sourceUrl: string | null;
  repo: string;
  title: string;
  description: string;
  harness: HarnessId;
  model: string | null;
  stage: string;
  stageCause: string | null;
  stageAtMs: number;
  activeAttempt: number;
  branch: string;
  driver: string | null;
  driverSinceMs: number | null;
  dismissedItem: string | null;
  openQuestion: { prompt: string; options: string[] } | null;
  stopReason: string | null;
  prNumber: number | null;
  prUrl: string | null;
  prHeadSha: string | null;
  ciState: string;
  checks: { passed: number; total: number; status: string } | null;
  revertStatus: string | null;
  revertReason: string | null;
  commandsUnpushed: number;
  claimedAtMs: number;
  finishedAtMs: number | null;
  attempts: Array<{
    attempt: number;
    branch: string;
    sandboxId: string | null;
    sandboxState: string;
    prNumber: number | null;
    prUrl: string | null;
    headSha: string | null;
    checksStatus: string | null;
    checksPassed: number;
    checksTotal: number;
    evidence: {
      stored: Array<{ name: string; blobSha: string; caption: string; width: number; height: number }>;
    } | null;
    createdAtMs: number;
  }>;
  commands: Array<{
    id: string;
    attempt: number;
    command: string;
    status: string;
    exitCode: number | null;
    output: string;
    actor: string | null;
    createdAtMs: number;
    finishedAtMs: number | null;
  }>;
  turns: Array<{
    id: string;
    attempt: number;
    n: number;
    kind: string;
    harness: string;
    model: string | null;
    status: string;
    outcome: string | null;
    inputTokens: number;
    outputTokens: number;
    costUsd: number | null;
    startedAtMs: number;
    endedAtMs: number | null;
  }>;
  events: StoredEvent[];
  latestSeq: number;
}

export function loadJobDetail(jobId: string): JobDetailData | null {
  const s = getServices();
  const r = s.fdb.sqlite.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) as
    | Record<string, unknown>
    | undefined;
  if (!r) return null;

  const attemptsRaw = s.fdb.sqlite
    .prepare("SELECT * FROM attempts WHERE job_id = ? ORDER BY attempt DESC")
    .all(jobId) as Array<Record<string, unknown>>;
  const commandsRaw = s.fdb.sqlite
    .prepare("SELECT * FROM commands WHERE job_id = ? ORDER BY created_at_ms DESC LIMIT 50")
    .all(jobId) as Array<Record<string, unknown>>;
  const turnsRaw = s.fdb.sqlite
    .prepare("SELECT * FROM turns WHERE job_id = ? ORDER BY attempt ASC, n ASC")
    .all(jobId) as Array<Record<string, unknown>>;
  const events = listJobEvents(s.fdb, jobId, 0, 500);

  return {
    id: String(r.id),
    key: String(r.key),
    source: String(r.source),
    sourceUrl: (r.source_url as string | null) ?? null,
    repo: String(r.repo),
    title: String(r.title),
    description: String(r.description),
    harness: HarnessId.parse(r.harness),
    model: (r.model as string | null) ?? null,
    stage: String(r.stage),
    stageCause: (r.stage_cause as string | null) ?? null,
    stageAtMs: Number(r.stage_at_ms),
    activeAttempt: Number(r.active_attempt),
    branch: String(r.branch),
    driver: (r.driver as string | null) ?? null,
    driverSinceMs: r.driver_since_ms === null ? null : Number(r.driver_since_ms),
    dismissedItem: (r.dismissed_item as string | null) ?? null,
    openQuestion: r.open_question_json
      ? (JSON.parse(String(r.open_question_json)) as { prompt: string; options: string[] })
      : null,
    stopReason: (r.stop_reason as string | null) ?? null,
    prNumber: r.pr_number === null ? null : Number(r.pr_number),
    prUrl: (r.pr_url as string | null) ?? null,
    prHeadSha: (r.pr_head_sha as string | null) ?? null,
    ciState: String(r.ci_state),
    checks: r.checks_json
      ? (JSON.parse(String(r.checks_json)) as { passed: number; total: number; status: string })
      : null,
    revertStatus: (r.revert_status as string | null) ?? null,
    revertReason: (r.revert_reason as string | null) ?? null,
    commandsUnpushed: Number(r.commands_unpushed ?? 0),
    claimedAtMs: Number(r.claimed_at_ms),
    finishedAtMs: r.finished_at_ms === null ? null : Number(r.finished_at_ms),
    attempts: attemptsRaw.map((a) => ({
      attempt: Number(a.attempt),
      branch: String(a.branch),
      sandboxId: (a.sandbox_id as string | null) ?? null,
      sandboxState: String(a.sandbox_state),
      prNumber: a.pr_number === null ? null : Number(a.pr_number),
      prUrl: (a.pr_url as string | null) ?? null,
      headSha: (a.head_sha as string | null) ?? null,
      checksStatus: (a.checks_status as string | null) ?? null,
      checksPassed: Number(a.checks_passed ?? 0),
      checksTotal: Number(a.checks_total ?? 0),
      evidence: a.evidence_json
        ? (JSON.parse(String(a.evidence_json)) as {
            stored: Array<{ name: string; blobSha: string; caption: string; width: number; height: number }>;
          })
        : null,
      createdAtMs: Number(a.created_at_ms),
    })),
    commands: commandsRaw.map((c) => ({
      id: String(c.id),
      attempt: Number(c.attempt),
      command: String(c.command),
      status: String(c.status),
      exitCode: c.exit_code === null ? null : Number(c.exit_code),
      output: String(c.output),
      actor: (c.actor as string | null) ?? null,
      createdAtMs: Number(c.created_at_ms),
      finishedAtMs: c.finished_at_ms === null ? null : Number(c.finished_at_ms),
    })),
    turns: turnsRaw.map((t) => ({
      id: String(t.id),
      attempt: Number(t.attempt),
      n: Number(t.n),
      kind: String(t.kind),
      harness: String(t.harness),
      model: (t.model as string | null) ?? null,
      status: String(t.status),
      outcome: (t.outcome as string | null) ?? null,
      inputTokens: Number(t.input_tokens ?? 0),
      outputTokens: Number(t.output_tokens ?? 0),
      costUsd: t.cost_usd === null ? null : Number(t.cost_usd),
      startedAtMs: Number(t.started_at_ms),
      endedAtMs: t.ended_at_ms === null ? null : Number(t.ended_at_ms),
    })),
    events,
    latestSeq: events.at(-1)?.seq ?? latestEventSeq(s.fdb),
  };
}

export interface SpendRow {
  label: string;
  turns: number;
  unpricedTurns: number;
  tokens: number;
  modelUsd: number;
  computeHours: number;
  computeUsd: number;
  totalUsd: number;
  spark: number[];
}

export interface SpendData {
  period: SpendPeriod;
  computeUsdPerHour: number;
  totalModelUsd: number;
  totalComputeUsd: number;
  totalTurns: number;
  unpricedTurns: number;
  series: Array<{
    bucketStartMs: number;
    label: string;
    modelUsd: number;
    computeUsd: number;
    turns: number;
  }>;
  byHarness: SpendRow[];
  byModel: SpendRow[];
  byRepo: SpendRow[];
}

export function loadSpendData(period: SpendPeriod): SpendData {
  const s = getServices();
  const settings = loadSettings(s.fdb);
  const rate = settings.computeUsdPerHour;

  const bucketMs = period.bucket === "hour" ? 3_600_000 : 86_400_000;
  const startAligned = Math.floor(period.fromMs / bucketMs) * bucketMs;
  const bucketCount = Math.max(1, Math.min(90, Math.ceil((period.toMs - startAligned) / bucketMs)));
  const series = Array.from({ length: bucketCount }, (_, i) => {
    const ts = startAligned + i * bucketMs;
    const d = new Date(ts);
    const label =
      period.bucket === "hour"
        ? `${String(d.getUTCHours()).padStart(2, "0")}:00Z`
        : `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    return { bucketStartMs: ts, label, modelUsd: 0, computeUsd: 0, turns: 0 };
  });

  const rows = s.fdb.sqlite
    .prepare(
      `SELECT t.harness, t.model, j.repo, t.input_tokens, t.output_tokens, t.cache_read_tokens, t.cache_write_tokens, t.cost_usd, t.started_at_ms, t.ended_at_ms
       FROM turns t JOIN jobs j ON j.id = t.job_id
       WHERE t.started_at_ms >= ? AND t.started_at_ms <= ?
       UNION ALL
       SELECT harness, model, repo, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, started_at_ms, ended_at_ms
       FROM pruned_turns
       WHERE started_at_ms >= ? AND started_at_ms <= ?`,
    )
    .all(period.fromMs, period.toMs, period.fromMs, period.toMs) as Array<{
    harness: string;
    model: string | null;
    repo: string;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_write_tokens: number;
    cost_usd: string | null;
    started_at_ms: number;
    ended_at_ms: number | null;
  }>;

  type Acc = { turns: number; unpriced: number; tokens: number; modelUsd: number; seconds: number; spark: number[] };
  const byH = new Map<string, Acc>();
  const byM = new Map<string, Acc>();
  const byR = new Map<string, Acc>();
  const bump = (map: Map<string, Acc>, key: string, idx: number, tokens: number, mUsd: number | null, secs: number) => {
    let acc = map.get(key);
    if (!acc) {
      acc = { turns: 0, unpriced: 0, tokens: 0, modelUsd: 0, seconds: 0, spark: Array(Math.min(bucketCount, 12)).fill(0) as number[] };
      map.set(key, acc);
    }
    acc.turns += 1;
    acc.tokens += tokens;
    acc.seconds += secs;
    if (mUsd !== null) acc.modelUsd += mUsd;
    else acc.unpriced += 1;
    const sIdx = Math.min(acc.spark.length - 1, Math.floor((idx / Math.max(1, bucketCount)) * acc.spark.length));
    acc.spark[sIdx] = (acc.spark[sIdx] ?? 0) + (mUsd ?? 0) + computeUsd(secs, rate);
  };

  let totalModelUsd = 0;
  let totalComputeUsd = 0;
  let unpricedTurns = 0;

  for (const row of rows) {
    const idx = Math.max(0, Math.min(bucketCount - 1, Math.floor((row.started_at_ms - startAligned) / bucketMs)));
    const tokens = row.input_tokens + row.output_tokens + row.cache_read_tokens + row.cache_write_tokens;
    const mUsd = row.cost_usd !== null ? Number(row.cost_usd) : null;
    const secs = Math.max(0, ((row.ended_at_ms ?? row.started_at_ms + 30_000) - row.started_at_ms) / 1000);
    const cUsd = computeUsd(secs, rate);

    const b = series[idx];
    if (b) {
      b.turns += 1;
      b.modelUsd += mUsd ?? 0;
      b.computeUsd += cUsd;
    }
    totalModelUsd += mUsd ?? 0;
    totalComputeUsd += cUsd;
    if (mUsd === null) unpricedTurns += 1;

    bump(byH, row.harness, idx, tokens, mUsd, secs);
    bump(byM, row.model ?? "default", idx, tokens, mUsd, secs);
    bump(byR, row.repo, idx, tokens, mUsd, secs);
  }

  const toRows = (map: Map<string, Acc>): SpendRow[] =>
    [...map.entries()]
      .map(([label, a]) => {
        const cUsd = computeUsd(a.seconds, rate);
        return {
          label,
          turns: a.turns,
          unpricedTurns: a.unpriced,
          tokens: a.tokens,
          modelUsd: a.modelUsd,
          computeHours: a.seconds / 3600,
          computeUsd: cUsd,
          totalUsd: a.modelUsd + cUsd,
          spark: a.spark,
        };
      })
      .sort((a, b) => b.totalUsd - a.totalUsd);

  return {
    period,
    computeUsdPerHour: rate,
    totalModelUsd,
    totalComputeUsd,
    totalTurns: rows.length,
    unpricedTurns,
    series,
    byHarness: toRows(byH),
    byModel: toRows(byM),
    byRepo: toRows(byR),
  };
}

export interface SnapshotBuildBar {
  id: string;
  target: string;
  kind: "base" | "warm";
  status: string;
  durationMs: number | null;
  error: string | null;
  createdAtMs: number;
  label: string;
}

export interface HealthPageData {
  checks: Record<HealthSection, HealthCheckResult>;
  readings: HealthReadings;
  heartbeats: Record<string, { atMs: number; detail: Record<string, unknown> }>;
  baseBars: SnapshotBuildBar[];
  warmBarsByRepo: Record<string, SnapshotBuildBar[]>;
}

export function loadHealthData(nowMs = Date.now()): HealthPageData {
  const s = getServices();
  const heartbeats = listHeartbeats(s.fdb);
  const settings = loadSettings(s.fdb);
  const gh = loadGitHubMeta();
  const teams = loadTeamsMeta();
  const connections = listConnections(s.fdb);

  const pendingTasks = (
    s.fdb.sqlite.prepare("SELECT COUNT(*) AS c FROM task_runs WHERE status IN ('pending','running')").get() as { c: number }
  ).c;
  const failedTasks = s.fdb.sqlite
    .prepare(
      "SELECT task_name, last_error, COUNT(*) AS streak FROM task_runs WHERE status = 'failed' GROUP BY task_name ORDER BY MAX(updated_at_ms) DESC LIMIT 5",
    )
    .all() as Array<{ task_name: string; last_error: string | null; streak: number }>;

  const deliveries24h = (
    s.fdb.sqlite
      .prepare("SELECT COUNT(*) AS c FROM events WHERE type = 'delivery.recorded' AND created_at_ms >= ?")
      .get(nowMs - 86_400_000) as { c: number }
  ).c;
  const lastDeliveryRow = s.fdb.sqlite
    .prepare("SELECT MAX(created_at_ms) AS m FROM events WHERE type = 'delivery.recorded'")
    .get() as { m: number | null };

  const activeSandboxes = (
    s.fdb.sqlite.prepare("SELECT COUNT(*) AS c FROM attempts WHERE sandbox_state = 'running'").get() as { c: number }
  ).c;
  const stoppedSandboxes = (
    s.fdb.sqlite.prepare("SELECT COUNT(*) AS c FROM attempts WHERE sandbox_state = 'suspended'").get() as { c: number }
  ).c;

  let sqliteSizeBytes = 0;
  let walSizeBytes = 0;
  try {
    if (fs.existsSync(/*turbopackIgnore: true*/ s.databasePath)) {
      sqliteSizeBytes = fs.statSync(/*turbopackIgnore: true*/ s.databasePath).size;
    }
    if (fs.existsSync(/*turbopackIgnore: true*/ `${s.databasePath}-wal`)) {
      walSizeBytes = fs.statSync(/*turbopackIgnore: true*/ `${s.databasePath}-wal`).size;
    }
  } catch {
    // ignore stat failure
  }

  const baseRows = s.fdb.sqlite
    .prepare("SELECT id, script_hash, status, duration_ms, error, created_at_ms FROM base_snapshots ORDER BY created_at_ms DESC LIMIT 90")
    .all() as Array<{
    id: string;
    script_hash: string;
    status: string;
    duration_ms: number | null;
    error: string | null;
    created_at_ms: number;
  }>;

  let consecutiveBaseFailures = 0;
  for (const b of baseRows) {
    if (b.status === "failed") consecutiveBaseFailures++;
    else break;
  }
  const latestBase = baseRows[0];

  const warmRows = s.fdb.sqlite
    .prepare("SELECT id, repo, warm_key, status, duration_ms, error, created_at_ms FROM warm_snapshots ORDER BY created_at_ms DESC LIMIT 360")
    .all() as Array<{
    id: string;
    repo: string;
    warm_key: string;
    status: string;
    duration_ms: number | null;
    error: string | null;
    created_at_ms: number;
  }>;

  const warmBarsByRepo: Record<string, SnapshotBuildBar[]> = {};
  const latestWarmByRepo = new Map<string, { status: string; error: string | null }>();
  for (const w of warmRows) {
    if (!latestWarmByRepo.has(w.repo)) {
      latestWarmByRepo.set(w.repo, { status: w.status, error: w.error });
    }
    const list = (warmBarsByRepo[w.repo] ??= []);
    if (list.length < 90) {
      list.push({
        id: w.id,
        target: w.repo,
        kind: "warm",
        status: w.status,
        durationMs: w.duration_ms,
        error: w.error,
        createdAtMs: w.created_at_ms,
        label: w.warm_key.slice(0, 10),
      });
    }
  }
  for (const key of Object.keys(warmBarsByRepo)) {
    warmBarsByRepo[key]?.reverse();
  }

  const diskPct =
    typeof heartbeats.sweep?.detail.diskFreePct === "number"
      ? heartbeats.sweep.detail.diskFreePct
      : null;

  const readings: HealthReadings = {
    reconcileAtMs: heartbeats.reconcile?.atMs ?? null,
    pendingTasks,
    failedSteps: failedTasks.map((f) => ({
      step: f.task_name,
      errorClass: "task_failed",
      message: f.last_error ?? "Unknown error",
      streak: f.streak,
    })),
    sources: [
      {
        kind: "github",
        configured: gh.configured,
        lastPollAtMs: gh.lastPollAtMs,
        lastDeliveryAtMs: lastDeliveryRow.m,
        deliveries24h,
      },
    ],
    teamsConfigured: teams.configured && teams.enabled,
    connectedHarnesses: connections.length,
    activeSandboxes,
    stoppedSandboxes,
    maxConcurrentJobs: settings.maxInFlight || s.maxConcurrentJobs,
    lastSweepAtMs: heartbeats.sweep?.atMs ?? null,
    diskFreePct: diskPct,
    minDiskFreePct: s.minDiskFreePct,
    sqliteSizeBytes,
    walSizeBytes,
    baseSnapshot: {
      status: latestBase
        ? ((latestBase.status === "retired" ? "ready" : latestBase.status) as HealthReadings["baseSnapshot"]["status"])
        : "missing",
      consecutiveFailures: consecutiveBaseFailures,
      lastError: latestBase?.error ?? null,
      updatedAtMs: latestBase?.created_at_ms ?? null,
    },
    warmSnapshots: [...latestWarmByRepo.entries()].map(([repo, val]) => ({
      repo,
      status: (val.status === "retired" ? "ready" : val.status) as "missing" | "building" | "ready" | "failed",
      lastError: val.error,
    })),
  };

  return {
    checks: healthOf(readings, nowMs),
    readings,
    heartbeats,
    baseBars: [...baseRows].reverse().map((b) => ({
      id: b.id,
      target: "Base image",
      kind: "base",
      status: b.status,
      durationMs: b.duration_ms,
      error: b.error,
      createdAtMs: b.created_at_ms,
      label: b.script_hash.slice(0, 10),
    })),
    warmBarsByRepo,
  };
}
