import {
  type EventType,
  type PayloadOf,
  parseLine,
  specFor,
  type StoredEvent,
} from "@factory/events";
import { openSealed, seal, needsReseal, type KeyRing } from "./sealed.js";
import type { FactoryDb } from "./client.js";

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

function rowToStoredEvent<T extends EventType>(row: {
  seq: number;
  stream: string;
  version: number;
  idempotency_key: string;
  type: string;
  payload_json: string;
  actor: string | null;
  created_at_ms: number;
}): StoredEvent<T> {
  return {
    seq: row.seq,
    stream: row.stream,
    version: row.version,
    idempotencyKey: row.idempotency_key,
    type: row.type as T,
    payload: JSON.parse(row.payload_json) as PayloadOf<T>,
    actor: row.actor,
    createdAtMs: row.created_at_ms,
  };
}

export function applyEventToProjections(fdb: FactoryDb, event: StoredEvent): void {
  const { sqlite } = fdb;
  const p = event.payload as Record<string, unknown>;
  const ts = event.createdAtMs;

  switch (event.type) {
    case "job.claimed": {
      sqlite
        .prepare(
          `INSERT INTO jobs (id, key, source, external_id, source_url, repo, title, description, harness, model, stage, stage_cause, stage_at_ms, active_attempt, branch, claimed_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 'claimed', ?, 1, ?, ?, ?)
           ON CONFLICT (id) DO NOTHING`,
        )
        .run(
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
        );
      sqlite
        .prepare(
          `INSERT INTO attempts (id, job_id, attempt, branch, created_at_ms, updated_at_ms)
           VALUES (?, ?, 1, ?, ?, ?)
           ON CONFLICT (id) DO NOTHING`,
        )
        .run(`${String(p.jobId)}#1`, String(p.jobId), String(p.branch), ts, ts);
      break;
    }
    case "job.stage_changed": {
      const jobId = event.stream.replace(/^job:/, "");
      const to = String(p.to);
      const terminal = to === "merged" || to === "failed";
      sqlite
        .prepare(
          `UPDATE jobs
           SET stage = ?, stage_cause = ?, stage_at_ms = ?, finished_at_ms = CASE WHEN ? THEN ? ELSE finished_at_ms END,
               open_question_json = CASE WHEN ? != 'waiting' THEN NULL ELSE open_question_json END,
               updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(to, String(p.cause), ts, terminal ? 1 : 0, ts, to, ts, jobId);
      break;
    }
    case "job.taken_over": {
      const jobId = event.stream.replace(/^job:/, "");
      sqlite
        .prepare("UPDATE jobs SET driver = ?, driver_since_ms = ?, updated_at_ms = ? WHERE id = ?")
        .run(event.actor ?? "operator:local", ts, ts, jobId);
      break;
    }
    case "job.handed_back": {
      const jobId = event.stream.replace(/^job:/, "");
      sqlite
        .prepare("UPDATE jobs SET driver = NULL, driver_since_ms = NULL, updated_at_ms = ? WHERE id = ?")
        .run(ts, jobId);
      break;
    }
    case "job.dismissed": {
      const jobId = event.stream.replace(/^job:/, "");
      sqlite
        .prepare("UPDATE jobs SET dismissed_item = ?, updated_at_ms = ? WHERE id = ?")
        .run(String(p.itemKey), ts, jobId);
      break;
    }
    case "job.stopped": {
      const jobId = event.stream.replace(/^job:/, "");
      sqlite
        .prepare("UPDATE jobs SET stop_reason = ?, updated_at_ms = ? WHERE id = ?")
        .run(String(p.reason), ts, jobId);
      break;
    }
    case "job.archived": {
      const jobId = event.stream.replace(/^job:/, "");
      sqlite
        .prepare("UPDATE jobs SET archived_at_ms = ?, updated_at_ms = ? WHERE id = ?")
        .run(Number(p.archivedAtMs), ts, jobId);
      break;
    }
    case "attempt.opened": {
      const jobId = String(p.jobId);
      const attempt = Number(p.attempt);
      const branch = String(p.branch);
      sqlite
        .prepare(
          `INSERT INTO attempts (id, job_id, attempt, branch, note, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO NOTHING`,
        )
        .run(`${jobId}#${attempt}`, jobId, attempt, branch, (p.note as string | null) ?? null, ts, ts);
      sqlite
        .prepare(
          "UPDATE jobs SET active_attempt = ?, branch = ?, stop_reason = NULL, pr_number = NULL, pr_url = NULL, pr_head_sha = NULL, ci_state = 'none', checks_json = NULL, commands_unpushed = 0, updated_at_ms = ? WHERE id = ?",
        )
        .run(attempt, branch, ts, jobId);
      break;
    }
    case "sandbox.allocated": {
      sqlite
        .prepare(
          "UPDATE attempts SET sandbox_id = ?, snapshot_id = ?, sandbox_state = 'creating', updated_at_ms = ? WHERE id = ?",
        )
        .run(
          String(p.sandboxId),
          (p.snapshotId as string | null) ?? null,
          ts,
          `${String(p.jobId)}#${Number(p.attempt)}`,
        );
      break;
    }
    case "sandbox.state_changed": {
      const attemptId = `${String(p.jobId)}#${Number(p.attempt)}`;
      const row = sqlite
        .prepare("SELECT awake_windows_json FROM attempts WHERE id = ?")
        .get(attemptId) as { awake_windows_json: string } | undefined;
      const windows: Array<[number, number | null]> = row ? JSON.parse(row.awake_windows_json) : [];
      const nextState = String(p.state);
      const last = windows.at(-1);
      if (nextState === "running" && (!last || last[1] !== null)) {
        windows.push([ts, null]);
      } else if (nextState !== "running" && last && last[1] === null) {
        last[1] = ts;
      }
      sqlite
        .prepare("UPDATE attempts SET sandbox_state = ?, awake_windows_json = ?, updated_at_ms = ? WHERE id = ?")
        .run(nextState, JSON.stringify(windows), ts, attemptId);
      break;
    }
    case "turn.requested": {
      sqlite
        .prepare(
          `INSERT INTO turns (id, job_id, attempt, n, kind, harness, model, status, prompt_note, started_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
           ON CONFLICT (id) DO NOTHING`,
        )
        .run(
          String(p.turnId),
          String(p.jobId),
          Number(p.attempt),
          Number(p.n),
          String(p.kind),
          String(p.harness),
          (p.model as string | null) ?? null,
          (p.promptNote as string | null) ?? null,
          ts,
        );
      break;
    }
    case "turn.dispatched": {
      sqlite
        .prepare(
          "UPDATE turns SET run_id = ?, generation = ?, status = 'running' WHERE id = ?",
        )
        .run(String(p.runId), Number(p.generation), String(p.turnId));
      break;
    }
    case "turn.finished": {
      sqlite
        .prepare(
          `UPDATE turns
           SET status = 'finished', outcome = ?, session_id = COALESCE(?, session_id),
               assessment_json = COALESCE(?, assessment_json), error = ?,
               input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?,
               cost_usd = ?, ended_at_ms = ?
           WHERE id = ?`,
        )
        .run(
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
        );
      sqlite
        .prepare("UPDATE jobs SET commands_unpushed = 0, updated_at_ms = ? WHERE id = ?")
        .run(ts, String(p.jobId));
      break;
    }
    case "question.asked": {
      const turnId = event.stream.replace(/^turn:/, "");
      const turnRow = sqlite.prepare("SELECT job_id FROM turns WHERE id = ?").get(turnId) as
        | { job_id: string }
        | undefined;
      if (turnRow) {
        sqlite
          .prepare("UPDATE jobs SET open_question_json = ?, updated_at_ms = ? WHERE id = ?")
          .run(JSON.stringify(p), ts, turnRow.job_id);
      }
      break;
    }
    case "command.requested": {
      const jobId = String(p.jobId);
      sqlite
        .prepare(
          `INSERT INTO commands (id, job_id, attempt, command, status, actor, created_at_ms)
           VALUES (?, ?, ?, ?, 'pending', ?, ?)
           ON CONFLICT (id) DO NOTHING`,
        )
        .run(String(p.commandId), jobId, Number(p.attempt), String(p.command), event.actor, ts);
      sqlite
        .prepare("UPDATE jobs SET commands_unpushed = commands_unpushed + 1, updated_at_ms = ? WHERE id = ?")
        .run(ts, jobId);
      break;
    }
    case "command.finished": {
      sqlite
        .prepare(
          "UPDATE commands SET status = ?, exit_code = ?, output = ?, finished_at_ms = ? WHERE id = ?",
        )
        .run(
          String(p.status),
          p.exitCode === null ? null : Number(p.exitCode),
          String(p.output),
          ts,
          String(p.commandId),
        );
      break;
    }
    case "pr.opened": {
      const jobId = String(p.jobId);
      const attemptId = `${jobId}#${Number(p.attempt)}`;
      sqlite
        .prepare(
          "UPDATE attempts SET pr_number = ?, pr_url = ?, head_sha = ?, evidence_json = COALESCE(?, evidence_json), updated_at_ms = ? WHERE id = ?",
        )
        .run(
          Number(p.number),
          String(p.url),
          String(p.headSha),
          p.evidence ? JSON.stringify(p.evidence) : null,
          ts,
          attemptId,
        );
      sqlite
        .prepare(
          "UPDATE jobs SET pr_number = ?, pr_url = ?, pr_head_sha = ?, ci_state = 'pending', updated_at_ms = ? WHERE id = ?",
        )
        .run(Number(p.number), String(p.url), String(p.headSha), ts, jobId);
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
      sqlite
        .prepare(
          "UPDATE attempts SET checks_status = ?, checks_passed = ?, checks_total = ?, updated_at_ms = ? WHERE id = ?",
        )
        .run(String(p.status), Number(p.passed), Number(p.total), ts, attemptId);
      sqlite
        .prepare("UPDATE jobs SET checks_json = ?, updated_at_ms = ? WHERE id = ?")
        .run(JSON.stringify(summary), ts, jobId);
      break;
    }
    case "merge.recorded": {
      const jobId = event.stream.replace(/^job:/, "");
      sqlite
        .prepare(
          `INSERT INTO merges (id, job_id, attempt, pr_number, sha, head_sha, main_before_sha, via, watch_state, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'watching', ?, ?)
           ON CONFLICT (id) DO NOTHING`,
        )
        .run(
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
        );
      sqlite
        .prepare("UPDATE jobs SET revert_status = 'watching', updated_at_ms = ? WHERE id = ?")
        .run(ts, jobId);
      break;
    }
    case "revert.recorded": {
      const jobId = event.stream.replace(/^job:/, "");
      sqlite
        .prepare(
          "UPDATE merges SET watch_state = ?, revert_pr_number = ?, revert_reason = ?, updated_at_ms = ? WHERE job_id = ? AND pr_number = ?",
        )
        .run(
          String(p.status),
          (p.revertPrNumber as number | null) ?? null,
          (p.reason as string | null) ?? null,
          ts,
          jobId,
          Number(p.prNumber),
        );
      sqlite
        .prepare("UPDATE jobs SET revert_status = ?, revert_reason = ?, updated_at_ms = ? WHERE id = ?")
        .run(String(p.status), (p.reason as string | null) ?? null, ts, jobId);
      break;
    }
    case "repo.added": {
      sqlite
        .prepare(
          `INSERT INTO repos (full_name, enabled, updated_at_ms) VALUES (?, 1, ?) ON CONFLICT (full_name) DO NOTHING`,
        )
        .run(String(p.repo), ts);
      break;
    }
    case "repo.enabled_changed": {
      sqlite
        .prepare("UPDATE repos SET enabled = ?, updated_at_ms = ? WHERE full_name = ?")
        .run(p.enabled ? 1 : 0, ts, String(p.repo));
      break;
    }
    case "repo.policy_changed": {
      sqlite
        .prepare(
          `UPDATE repos
           SET autonomy = ?, require_review = ?, default_harness = ?, default_model = ?, max_in_flight = ?, updated_at_ms = ?
           WHERE full_name = ?`,
        )
        .run(
          String(p.autonomy),
          p.requireReview ? 1 : 0,
          (p.defaultHarness as string | null) ?? null,
          (p.defaultModel as string | null) ?? null,
          (p.maxInFlight as number | null) ?? null,
          ts,
          String(p.repo),
        );
      break;
    }
    case "settings.changed": {
      sqlite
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
          String(p.defaultHarness),
          (p.defaultModel as string | null) ?? null,
          Number(p.maxInFlight),
          String(p.computeUsdPerHour),
          ts,
        );
      break;
    }
    default:
      break;
  }
}

export function appendEvent<T extends EventType>(
  fdb: FactoryDb,
  input: AppendEventInput<T>,
): AppendResult<T> {
  const spec = specFor(input.type);
  if (!spec) throw new Error(`unknown event type: ${input.type}`);
  const validated = spec.schema.parse(input.payload) as PayloadOf<T>;
  const createdAtMs = input.createdAtMs ?? Date.now();

  const result = fdb.runImmediate(() => {
    const existing = fdb.sqlite
      .prepare("SELECT * FROM events WHERE idempotency_key = ?")
      .get(input.idempotencyKey) as
      | {
          seq: number;
          stream: string;
          version: number;
          idempotency_key: string;
          type: string;
          payload_json: string;
          actor: string | null;
          created_at_ms: number;
        }
      | undefined;
    if (existing) {
      return { event: rowToStoredEvent<T>(existing), duplicate: true };
    }

    const head = fdb.sqlite
      .prepare("SELECT COALESCE(MAX(version), 0) AS v FROM events WHERE stream = ?")
      .get(input.stream) as { v: number };
    if (input.expectedVersion !== undefined && head.v !== input.expectedVersion) {
      throw new VersionConflict(input.stream, input.expectedVersion, head.v);
    }
    const version = head.v + 1;

    const inserted = fdb.sqlite
      .prepare(
        `INSERT INTO events (stream, version, idempotency_key, type, payload_json, actor, created_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         RETURNING seq`,
      )
      .get(
        input.stream,
        version,
        input.idempotencyKey,
        input.type,
        JSON.stringify(validated),
        input.actor ?? null,
        createdAtMs,
      ) as { seq: number };

    const stored: StoredEvent<T> = {
      seq: inserted.seq,
      stream: input.stream,
      version,
      idempotencyKey: input.idempotencyKey,
      type: input.type,
      payload: validated,
      actor: input.actor ?? null,
      createdAtMs,
    };
    applyEventToProjections(fdb, stored as unknown as StoredEvent);
    return { event: stored, duplicate: false };
  });

  if (!result.duplicate && globalOnCommit) {
    globalOnCommit([result.event as unknown as StoredEvent]);
  }
  return result;
}

/**
 * Persists a micro-batch of numbered JSONL driver log lines in a single BEGIN IMMEDIATE transaction.
 * Duplicate or already-stored seq numbers are skipped cleanly so crash reattachment never duplicates rows.
 */
export function appendTurnLines(
  fdb: FactoryDb,
  turnId: string,
  rawLines: readonly string[],
): StoredEvent[] {
  if (rawLines.length === 0) return [];
  const stream = `turn:${turnId}`;
  const storedEvents: StoredEvent[] = [];

  fdb.runImmediate(() => {
    const head = fdb.sqlite
      .prepare("SELECT COALESCE(MAX(version), 0) AS v FROM events WHERE stream = ?")
      .get(stream) as { v: number };
    let maxVersion = head.v;

    for (const raw of rawLines) {
      const parsed = parseLine(raw);
      if (parsed.seq <= maxVersion) continue;
      const key = `turn-line:${turnId}:${parsed.seq}`;
      const existing = fdb.sqlite
        .prepare("SELECT seq FROM events WHERE idempotency_key = ?")
        .get(key);
      if (existing) continue;
      const createdAtMs = Date.parse(parsed.at) || Date.now();
      const inserted = fdb.sqlite
        .prepare(
          `INSERT INTO events (stream, version, idempotency_key, type, payload_json, actor, created_at_ms)
           VALUES (?, ?, ?, ?, ?, 'factory', ?)
           RETURNING seq`,
        )
        .get(stream, parsed.seq, key, parsed.type, JSON.stringify(parsed.p), createdAtMs) as {
        seq: number;
      };
      maxVersion = Math.max(maxVersion, parsed.seq);
      const ev: StoredEvent = {
        seq: inserted.seq,
        stream,
        version: parsed.seq,
        idempotencyKey: key,
        type: parsed.type,
        payload: parsed.p,
        actor: "factory",
        createdAtMs,
      };
      applyEventToProjections(fdb, ev);
      storedEvents.push(ev);
    }
  });

  if (storedEvents.length > 0 && globalOnCommit) {
    globalOnCommit(storedEvents);
  }
  return storedEvents;
}

export function streamHeadVersion(fdb: FactoryDb, stream: string): number {
  const row = fdb.sqlite
    .prepare("SELECT COALESCE(MAX(version), 0) AS v FROM events WHERE stream = ?")
    .get(stream) as { v: number };
  return row.v;
}

export function latestEventSeq(fdb: FactoryDb): number {
  const row = fdb.sqlite
    .prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM events")
    .get() as { s: number };
  return row.s;
}

export function rebuildProjections(fdb: FactoryDb): { replayed: number } {
  let replayed = 0;
  fdb.runImmediate(() => {
    fdb.sqlite.exec(`
      DELETE FROM jobs;
      DELETE FROM attempts;
      DELETE FROM turns;
      DELETE FROM commands;
      DELETE FROM merges;
    `);
    const rows = fdb.sqlite
      .prepare("SELECT * FROM events ORDER BY seq ASC")
      .all() as Array<{
      seq: number;
      stream: string;
      version: number;
      idempotency_key: string;
      type: string;
      payload_json: string;
      actor: string | null;
      created_at_ms: number;
    }>;
    for (const row of rows) {
      applyEventToProjections(fdb, rowToStoredEvent(row));
      replayed++;
    }
  });
  return { replayed };
}

export function resealAll(fdb: FactoryDb, ring: KeyRing): { updated: number; current: number } {
  let updated = 0;
  let current = 0;

  const tables: ReadonlyArray<{ table: string; pk: string; col: string; aadFor: (id: string) => string }> = [
    { table: "secrets", pk: "id", col: "sealed_value", aadFor: (id) => `secrets.sealed_value:${id}` },
    { table: "github_app", pk: "id", col: "sealed_secrets", aadFor: () => "github_app.sealed_secrets" },
    { table: "harness_connections", pk: "harness", col: "sealed_credential", aadFor: (id) => `harness_connections:${id}` },
    { table: "source_connections", pk: "kind", col: "sealed_secrets", aadFor: (id) => `source_connections:${id}` },
    { table: "chat_connections", pk: "kind", col: "sealed_secrets", aadFor: (id) => `chat_connections:${id}` },
  ];

  fdb.runImmediate(() => {
    for (const t of tables) {
      const rows = fdb.sqlite
        .prepare(`SELECT ${t.pk} AS id, ${t.col} AS val FROM ${t.table} WHERE ${t.col} IS NOT NULL`)
        .all() as Array<{ id: string; val: string }>;
      for (const row of rows) {
        if (!needsReseal(ring.current, row.val)) {
          current++;
          continue;
        }
        const aad = t.aadFor(row.id);
        const plaintext = openSealed(ring, aad, row.val);
        const next = seal(ring.current, aad, plaintext);
        fdb.sqlite
          .prepare(`UPDATE ${t.table} SET ${t.col} = ? WHERE ${t.pk} = ?`)
          .run(next, row.id);
        updated++;
      }
    }
  });

  return { updated, current };
}
