import {
  type EventType,
  type PayloadOf,
  parseLine,
  specFor,
  type StoredEvent,
} from "@factory/events";
import type { FactoryDb, QueryExecutor } from "./client.js";
import { openSealed, seal, needsReseal, type KeyRing } from "./sealed.js";

export const EVENTS_NOTIFY_CHANNEL = "factory_events";

export class VersionConflict extends Error {
  constructor(
    public readonly stream: string,
    public readonly expectedVersion: number,
    public readonly actualVersion: number,
  ) {
    super(`version conflict on ${stream}: expected ${expectedVersion}, got ${actualVersion}`);
    this.name = "VersionConflict";
  }
}

export interface AppendEventInput<T extends EventType = EventType> {
  stream: string;
  idempotencyKey: string;
  type: T;
  payload: PayloadOf<T>;
  actor?: string | null;
  expectedVersion?: number;
  createdAtMs?: number;
}

export interface AppendResult<T extends EventType = EventType> {
  event: StoredEvent<T>;
  duplicate: boolean;
}

export type OnCommitHook = (events: readonly StoredEvent[]) => void;

let globalOnCommit: OnCommitHook | null = null;
export function setOnCommitHook(hook: OnCommitHook | null): void {
  globalOnCommit = hook;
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

function rowToStoredEvent<T extends EventType>(row: RawEventRow): StoredEvent<T> {
  return {
    seq: Number(row.seq),
    stream: row.stream,
    version: Number(row.version),
    idempotencyKey: row.idempotency_key,
    type: row.type as T,
    payload: JSON.parse(row.payload_json) as PayloadOf<T>,
    actor: row.actor,
    createdAtMs: Number(row.created_at_ms),
  };
}

export async function applyEventToProjections(
  tx: QueryExecutor,
  event: StoredEvent,
): Promise<void> {
  const p = event.payload as Record<string, unknown>;
  const ts = event.createdAtMs;

  switch (event.type) {
    case "job.claimed": {
      await tx.query(
        `INSERT INTO jobs (id, key, source, external_id, source_url, repo, title, description, harness, model, stage, stage_cause, stage_at_ms, active_attempt, branch, claimed_at_ms, updated_at_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'queued', 'claimed', $11, 1, $12, $13, $14)
         ON CONFLICT (id) DO NOTHING`,
        [
          String(p.jobId),
          String(p.jobKey),
          String(p.source),
          String(p.externalId),
          (p.sourceUrl as string | null) ?? null,
          String(p.repo),
          String(p.title),
          String(p.description),
          String(p.harness),
          (p.model as string | null) ?? null,
          ts,
          String(p.branch),
          ts,
          ts,
        ],
      );
      await tx.query(
        `INSERT INTO attempts (id, job_id, attempt, branch, created_at_ms, updated_at_ms)
         VALUES ($1, $2, 1, $3, $4, $5)
         ON CONFLICT (id) DO NOTHING`,
        [`${String(p.jobId)}#1`, String(p.jobId), String(p.branch), ts, ts],
      );
      break;
    }
    case "job.stage_changed": {
      const jobId = event.stream.replace(/^job:/, "");
      const to = String(p.to);
      const terminal = to === "merged" || to === "failed";
      await tx.query(
        `UPDATE jobs
         SET stage = $1,
             stage_cause = $2,
             stage_at_ms = $3,
             finished_at_ms = CASE WHEN $4::boolean THEN $3::bigint ELSE finished_at_ms END,
             open_question_json = CASE WHEN $1 <> 'waiting' THEN NULL ELSE open_question_json END,
             updated_at_ms = $3
         WHERE id = $5`,
        [to, String(p.cause), ts, terminal, jobId],
      );
      break;
    }
    case "job.taken_over": {
      const jobId = event.stream.replace(/^job:/, "");
      await tx.query(
        "UPDATE jobs SET driver = $1, driver_since_ms = $2, updated_at_ms = $2 WHERE id = $3",
        [event.actor ?? "operator:local", ts, jobId],
      );
      break;
    }
    case "job.handed_back": {
      const jobId = event.stream.replace(/^job:/, "");
      await tx.query(
        "UPDATE jobs SET driver = NULL, driver_since_ms = NULL, updated_at_ms = $1 WHERE id = $2",
        [ts, jobId],
      );
      break;
    }
    case "job.dismissed": {
      const jobId = event.stream.replace(/^job:/, "");
      await tx.query(
        "UPDATE jobs SET dismissed_item = $1, updated_at_ms = $2 WHERE id = $3",
        [String(p.itemKey), ts, jobId],
      );
      break;
    }
    case "job.stopped": {
      const jobId = event.stream.replace(/^job:/, "");
      await tx.query(
        "UPDATE jobs SET stop_reason = $1, updated_at_ms = $2 WHERE id = $3",
        [String(p.reason), ts, jobId],
      );
      break;
    }
    case "job.archived": {
      const jobId = event.stream.replace(/^job:/, "");
      await tx.query(
        "UPDATE jobs SET archived_at_ms = $1, updated_at_ms = $2 WHERE id = $3",
        [Number(p.archivedAtMs), ts, jobId],
      );
      break;
    }
    case "attempt.opened": {
      const jobId = String(p.jobId);
      const attempt = Number(p.attempt);
      const branch = String(p.branch);
      await tx.query(
        `INSERT INTO attempts (id, job_id, attempt, branch, note, created_at_ms, updated_at_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO NOTHING`,
        [`${jobId}#${attempt}`, jobId, attempt, branch, (p.note as string | null) ?? null, ts, ts],
      );
      await tx.query(
        `UPDATE jobs
         SET active_attempt = $1, branch = $2, stop_reason = NULL, pr_number = NULL, pr_url = NULL,
             pr_head_sha = NULL, ci_state = 'none', checks_json = NULL, commands_unpushed = 0, updated_at_ms = $3
         WHERE id = $4`,
        [attempt, branch, ts, jobId],
      );
      break;
    }
    case "sandbox.allocated": {
      await tx.query(
        "UPDATE attempts SET sandbox_id = $1, snapshot_id = $2, sandbox_state = 'creating', updated_at_ms = $3 WHERE id = $4",
        [
          String(p.sandboxId),
          (p.snapshotId as string | null) ?? null,
          ts,
          `${String(p.jobId)}#${Number(p.attempt)}`,
        ],
      );
      break;
    }
    case "sandbox.state_changed": {
      const attemptId = `${String(p.jobId)}#${Number(p.attempt)}`;
      const row = await tx.queryOne<{ awake_windows_json: string }>(
        "SELECT awake_windows_json FROM attempts WHERE id = $1",
        [attemptId],
      );
      const windows: Array<[number, number | null]> = row
        ? (JSON.parse(row.awake_windows_json) as Array<[number, number | null]>)
        : [];
      const nextState = String(p.state);
      const last = windows.at(-1);
      if (nextState === "running" && (!last || last[1] !== null)) {
        windows.push([ts, null]);
      } else if (nextState !== "running" && last && last[1] === null) {
        last[1] = ts;
      }
      await tx.query(
        "UPDATE attempts SET sandbox_state = $1, awake_windows_json = $2, updated_at_ms = $3 WHERE id = $4",
        [nextState, JSON.stringify(windows), ts, attemptId],
      );
      break;
    }
    case "turn.requested": {
      await tx.query(
        `INSERT INTO turns (id, job_id, attempt, n, kind, harness, model, status, prompt_note, started_at_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9)
         ON CONFLICT (id) DO NOTHING`,
        [
          String(p.turnId),
          String(p.jobId),
          Number(p.attempt),
          Number(p.n),
          String(p.kind),
          String(p.harness),
          (p.model as string | null) ?? null,
          (p.promptNote as string | null) ?? null,
          ts,
        ],
      );
      break;
    }
    case "turn.dispatched": {
      await tx.query(
        "UPDATE turns SET run_id = $1, generation = $2, status = 'running' WHERE id = $3",
        [String(p.runId), Number(p.generation), String(p.turnId)],
      );
      break;
    }
    case "turn.finished": {
      await tx.query(
        `UPDATE turns
         SET status = 'finished',
             outcome = $1,
             session_id = COALESCE($2, session_id),
             assessment_json = COALESCE($3, assessment_json),
             error = $4,
             input_tokens = $5,
             output_tokens = $6,
             cache_read_tokens = $7,
             cache_write_tokens = $8,
             cost_usd = $9,
             ended_at_ms = $10
         WHERE id = $11`,
        [
          String(p.outcome),
          (p.sessionId as string | null) ?? null,
          p.assessment ? JSON.stringify(p.assessment) : null,
          (p.error as string | null) ?? null,
          Number(p.inputTokens ?? 0),
          Number(p.outputTokens ?? 0),
          Number(p.cacheReadTokens ?? 0),
          Number(p.cacheWriteTokens ?? 0),
          p.costUsd === null || p.costUsd === undefined ? null : String(p.costUsd),
          ts,
          String(p.turnId),
        ],
      );
      await tx.query(
        `UPDATE jobs
         SET commands_unpushed = COALESCE(
               (SELECT COUNT(*) FROM commands WHERE job_id = $2 AND status = 'pending'),
               0
             ),
             updated_at_ms = $1
         WHERE id = $2`,
        [ts, String(p.jobId)],
      );
      break;
    }
    case "question.asked": {
      const turnId = event.stream.replace(/^turn:/, "");
      const turnRow = await tx.queryOne<{ job_id: string }>(
        "SELECT job_id FROM turns WHERE id = $1",
        [turnId],
      );
      if (turnRow) {
        await tx.query(
          "UPDATE jobs SET open_question_json = $1, updated_at_ms = $2 WHERE id = $3",
          [JSON.stringify(p), ts, turnRow.job_id],
        );
      }
      break;
    }
    case "command.requested": {
      const jobId = String(p.jobId);
      await tx.query(
        `INSERT INTO commands (id, job_id, attempt, command, status, actor, created_at_ms)
         VALUES ($1, $2, $3, $4, 'pending', $5, $6)
         ON CONFLICT (id) DO NOTHING`,
        [String(p.commandId), jobId, Number(p.attempt), String(p.command), event.actor, ts],
      );
      await tx.query(
        "UPDATE jobs SET commands_unpushed = commands_unpushed + 1, updated_at_ms = $1 WHERE id = $2",
        [ts, jobId],
      );
      break;
    }
    case "command.finished": {
      await tx.query(
        "UPDATE commands SET status = $1, exit_code = $2, output = $3, finished_at_ms = $4 WHERE id = $5",
        [
          String(p.status),
          p.exitCode === null ? null : Number(p.exitCode),
          String(p.output),
          ts,
          String(p.commandId),
        ],
      );
      break;
    }
    case "pr.opened": {
      const jobId = String(p.jobId);
      const attemptId = `${jobId}#${Number(p.attempt)}`;
      await tx.query(
        "UPDATE attempts SET pr_number = $1, pr_url = $2, head_sha = $3, evidence_json = COALESCE($4, evidence_json), updated_at_ms = $5 WHERE id = $6",
        [
          Number(p.number),
          String(p.url),
          String(p.headSha),
          p.evidence ? JSON.stringify(p.evidence) : null,
          ts,
          attemptId,
        ],
      );
      await tx.query(
        "UPDATE jobs SET pr_number = $1, pr_url = $2, pr_head_sha = $3, ci_state = 'pending', updated_at_ms = $4 WHERE id = $5",
        [Number(p.number), String(p.url), String(p.headSha), ts, jobId],
      );
      break;
    }
    case "checks.finished": {
      const jobId = String(p.jobId);
      const attemptId = `${jobId}#${Number(p.attempt)}`;
      const summary = {
        passed: Number(p.passed),
        total: Number(p.total),
        status: String(p.status) === "passed" ? "passed" : "failed",
      };
      await tx.query(
        "UPDATE attempts SET checks_status = $1, checks_passed = $2, checks_total = $3, updated_at_ms = $4 WHERE id = $5",
        [String(p.status), Number(p.passed), Number(p.total), ts, attemptId],
      );
      await tx.query(
        "UPDATE jobs SET checks_json = $1, updated_at_ms = $2 WHERE id = $3",
        [JSON.stringify(summary), ts, jobId],
      );
      break;
    }
    case "merge.recorded": {
      const jobId = event.stream.replace(/^job:/, "");
      await tx.query(
        `INSERT INTO merges (id, job_id, attempt, pr_number, sha, head_sha, main_before_sha, via, watch_state, created_at_ms, updated_at_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'watching', $9, $10)
         ON CONFLICT (id) DO NOTHING`,
        [
          `merge:${jobId}:${Number(p.prNumber)}:${String(p.sha)}`,
          jobId,
          Number(p.attempt),
          Number(p.prNumber),
          String(p.sha),
          String(p.headSha),
          (p.mainBeforeSha as string | null) ?? null,
          String(p.via),
          ts,
          ts,
        ],
      );
      await tx.query(
        "UPDATE jobs SET revert_status = 'watching', updated_at_ms = $1 WHERE id = $2",
        [ts, jobId],
      );
      break;
    }
    case "revert.recorded": {
      const jobId = event.stream.replace(/^job:/, "");
      await tx.query(
        "UPDATE merges SET watch_state = $1, revert_pr_number = $2, revert_reason = $3, updated_at_ms = $4 WHERE job_id = $5 AND pr_number = $6",
        [
          String(p.status),
          (p.revertPrNumber as number | null) ?? null,
          (p.reason as string | null) ?? null,
          ts,
          jobId,
          Number(p.prNumber),
        ],
      );
      await tx.query(
        "UPDATE jobs SET revert_status = $1, revert_reason = $2, updated_at_ms = $3 WHERE id = $4",
        [String(p.status), (p.reason as string | null) ?? null, ts, jobId],
      );
      break;
    }
    case "repo.added": {
      await tx.query(
        "INSERT INTO repos (full_name, enabled, updated_at_ms) VALUES ($1, TRUE, $2) ON CONFLICT (full_name) DO NOTHING",
        [String(p.repo), ts],
      );
      break;
    }
    case "repo.enabled_changed": {
      await tx.query(
        "UPDATE repos SET enabled = $1, updated_at_ms = $2 WHERE full_name = $3",
        [Boolean(p.enabled), ts, String(p.repo)],
      );
      break;
    }
    case "repo.policy_changed": {
      await tx.query(
        `UPDATE repos
         SET autonomy = $1, require_review = $2, default_harness = $3, default_model = $4, max_in_flight = $5, updated_at_ms = $6
         WHERE full_name = $7`,
        [
          String(p.autonomy),
          Boolean(p.requireReview),
          (p.defaultHarness as string | null) ?? null,
          (p.defaultModel as string | null) ?? null,
          (p.maxInFlight as number | null) ?? null,
          ts,
          String(p.repo),
        ],
      );
      break;
    }
    case "settings.changed": {
      await tx.query(
        `INSERT INTO workspace_settings (id, default_harness, default_model, max_in_flight, compute_usd_per_hour, updated_at_ms)
         VALUES ('default', $1, $2, $3, $4, $5)
         ON CONFLICT (id) DO UPDATE SET
           default_harness = excluded.default_harness,
           default_model = excluded.default_model,
           max_in_flight = excluded.max_in_flight,
           compute_usd_per_hour = excluded.compute_usd_per_hour,
           updated_at_ms = excluded.updated_at_ms`,
        [
          String(p.defaultHarness),
          (p.defaultModel as string | null) ?? null,
          Number(p.maxInFlight),
          String(p.computeUsdPerHour),
          ts,
        ],
      );
      break;
    }
    default:
      break;
  }
}

export async function appendEvent<T extends EventType>(
  fdb: FactoryDb,
  input: AppendEventInput<T>,
): Promise<AppendResult<T>> {
  const spec = specFor(input.type);
  if (!spec) throw new Error(`unknown event type: ${input.type}`);
  const validated = spec.schema.parse(input.payload) as PayloadOf<T>;
  const createdAtMs = input.createdAtMs ?? Date.now();

  const result = await fdb.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [input.stream]);

    const existing = await tx.queryOne<RawEventRow>(
      "SELECT * FROM events WHERE idempotency_key = $1",
      [input.idempotencyKey],
    );
    if (existing) {
      return { event: rowToStoredEvent<T>(existing), duplicate: true };
    }

    const head = await tx.queryOne<{ v: number | string }>(
      "SELECT COALESCE(MAX(version), 0) AS v FROM events WHERE stream = $1",
      [input.stream],
    );
    const headVersion = Number(head?.v ?? 0);
    if (input.expectedVersion !== undefined && headVersion !== input.expectedVersion) {
      throw new VersionConflict(input.stream, input.expectedVersion, headVersion);
    }
    const version = headVersion + 1;

    const inserted = await tx.queryOne<{ seq: string | number }>(
      `INSERT INTO events (stream, version, idempotency_key, type, payload_json, actor, created_at_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING seq`,
      [
        input.stream,
        version,
        input.idempotencyKey,
        input.type,
        JSON.stringify(validated),
        input.actor ?? null,
        createdAtMs,
      ],
    );
    if (!inserted) {
      throw new Error("failed to insert event");
    }

    const stored: StoredEvent<T> = {
      seq: Number(inserted.seq),
      stream: input.stream,
      version,
      idempotencyKey: input.idempotencyKey,
      type: input.type,
      payload: validated,
      actor: input.actor ?? null,
      createdAtMs,
    };
    await applyEventToProjections(tx, stored as unknown as StoredEvent);
    await tx.query("SELECT pg_notify($1, $2)", [EVENTS_NOTIFY_CHANNEL, String(stored.seq)]);
    return { event: stored, duplicate: false };
  });

  if (!result.duplicate && globalOnCommit) {
    globalOnCommit([result.event as unknown as StoredEvent]);
  }
  return result;
}

/**
 * Persists a micro-batch of numbered JSONL driver log lines in a single Postgres transaction.
 * Duplicate or already-stored seq numbers are skipped cleanly so crash reattachment never duplicates rows.
 */
export async function appendTurnLines(
  fdb: FactoryDb,
  turnId: string,
  rawLines: readonly string[],
): Promise<StoredEvent[]> {
  if (rawLines.length === 0) return [];
  const stream = `turn:${turnId}`;
  const storedEvents: StoredEvent[] = [];

  await fdb.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [stream]);

    const head = await tx.queryOne<{ v: number | string }>(
      "SELECT COALESCE(MAX(version), 0) AS v FROM events WHERE stream = $1",
      [stream],
    );
    let maxVersion = Number(head?.v ?? 0);

    for (const raw of rawLines) {
      const parsed = parseLine(raw);
      if (parsed.seq <= maxVersion) continue;
      const key = `turn-line:${turnId}:${parsed.seq}`;
      const existing = await tx.queryOne<{ seq: string | number }>(
        "SELECT seq FROM events WHERE idempotency_key = $1",
        [key],
      );
      if (existing) continue;
      const createdAtMs = Date.parse(parsed.at) || Date.now();
      const inserted = await tx.queryOne<{ seq: string | number }>(
        `INSERT INTO events (stream, version, idempotency_key, type, payload_json, actor, created_at_ms)
         VALUES ($1, $2, $3, $4, $5, 'factory', $6)
         RETURNING seq`,
        [stream, parsed.seq, key, parsed.type, JSON.stringify(parsed.p), createdAtMs],
      );
      if (!inserted) continue;
      maxVersion = Math.max(maxVersion, parsed.seq);
      const ev: StoredEvent = {
        seq: Number(inserted.seq),
        stream,
        version: parsed.seq,
        idempotencyKey: key,
        type: parsed.type,
        payload: parsed.p,
        actor: "factory",
        createdAtMs,
      };
      await applyEventToProjections(tx, ev);
      storedEvents.push(ev);
    }

    const lastSeq = storedEvents.at(-1)?.seq;
    if (lastSeq !== undefined) {
      await tx.query("SELECT pg_notify($1, $2)", [EVENTS_NOTIFY_CHANNEL, String(lastSeq)]);
    }
  });

  if (storedEvents.length > 0 && globalOnCommit) {
    globalOnCommit(storedEvents);
  }
  return storedEvents;
}

export async function streamHeadVersion(fdb: FactoryDb, stream: string): Promise<number> {
  const row = await fdb.queryOne<{ v: number | string }>(
    "SELECT COALESCE(MAX(version), 0) AS v FROM events WHERE stream = $1",
    [stream],
  );
  return Number(row?.v ?? 0);
}

export async function latestEventSeq(fdb: FactoryDb): Promise<number> {
  const row = await fdb.queryOne<{ s: number | string }>(
    "SELECT COALESCE(MAX(seq), 0) AS s FROM events",
  );
  return Number(row?.s ?? 0);
}

export async function rebuildProjections(fdb: FactoryDb): Promise<{ replayed: number }> {
  let replayed = 0;
  await fdb.transaction(async (tx) => {
    await tx.exec(`
      DELETE FROM jobs;
      DELETE FROM attempts;
      DELETE FROM turns;
      DELETE FROM commands;
      DELETE FROM merges;
    `);
    const rows = await tx.query<RawEventRow>("SELECT * FROM events ORDER BY seq ASC");
    for (const row of rows) {
      await applyEventToProjections(tx, rowToStoredEvent(row));
      replayed++;
    }
  });
  return { replayed };
}

export async function resealAll(
  fdb: FactoryDb,
  ring: KeyRing,
): Promise<{ updated: number; current: number }> {
  let updated = 0;
  let current = 0;

  const tables: ReadonlyArray<{
    table: string;
    pk: string;
    col: string;
    aadFor: (id: string) => string;
    fallbackAad?: string;
  }> = [
    { table: "secrets", pk: "id", col: "sealed_value", aadFor: (id) => `secrets.sealed_value:${id}` },
    {
      table: "github_app",
      pk: "id",
      col: "sealed_secrets",
      aadFor: () => "github_app:default",
      fallbackAad: "github_app.sealed_secrets",
    },
    { table: "harness_connections", pk: "harness", col: "sealed_credential", aadFor: (id) => `harness_connections:${id}` },
    { table: "source_connections", pk: "kind", col: "sealed_secrets", aadFor: (id) => `source_connections:${id}` },
    { table: "chat_connections", pk: "kind", col: "sealed_secrets", aadFor: (id) => `chat_connections:${id}` },
  ];

  await fdb.transaction(async (tx) => {
    for (const t of tables) {
      const rows = await tx.query<{ id: string; val: string }>(
        `SELECT ${t.pk} AS id, ${t.col} AS val FROM ${t.table} WHERE ${t.col} IS NOT NULL`,
      );
      for (const row of rows) {
        const aad = t.aadFor(row.id);
        let plaintext: string;
        try {
          plaintext = openSealed(ring, aad, row.val);
          if (!needsReseal(ring.current, row.val)) {
            current++;
            continue;
          }
        } catch (err) {
          if (!t.fallbackAad) {
            if (!needsReseal(ring.current, row.val)) {
              current++;
              continue;
            }
            throw err;
          }
          plaintext = openSealed(ring, t.fallbackAad, row.val);
        }
        const next = seal(ring.current, aad, plaintext);
        await tx.query(`UPDATE ${t.table} SET ${t.col} = $1 WHERE ${t.pk} = $2`, [next, row.id]);
        updated++;
      }
    }
  });

  return { updated, current };
}
