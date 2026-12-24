import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { computeWarmKey, parseRecipeJson, SandboxId, SnapshotId } from "@factory/core";
import { appendEvent, listActiveJobIds, recordHeartbeat } from "@factory/db";
import { buildUnderLease } from "@factory/sandbox";
import { claimJob } from "@factory/sources";
import type { TaskContext } from "@factory/workflows";
import type { WorkerDeps } from "../services.js";

const BASE_SCRIPT_PATH = path.resolve(import.meta.dirname, "../../../../packages/sandbox/provision/base.sh");

function baseScriptHash(): string {
  if (!fs.existsSync(BASE_SCRIPT_PATH)) return "missing-script";
  return crypto.createHash("sha256").update(fs.readFileSync(BASE_SCRIPT_PATH)).digest("hex").slice(0, 12);
}

export async function handleBuildBaseSnapshot(
  deps: WorkerDeps,
  ctx: TaskContext,
): Promise<{ imageTag: string | null }> {
  const cap = await deps.sandboxes.capacity();
  if (cap.diskFreePct !== null && cap.diskFreePct < deps.minDiskFreePct) {
    throw new Error(
      `disk_guard: free disk ${cap.diskFreePct.toFixed(1)}% < ${deps.minDiskFreePct}% threshold`,
    );
  }
  const hash = baseScriptHash();
  const imageTag = `factory-base:${hash}`;
  const id = `base_${hash}_${Date.now()}`;
  const start = Date.now();

  const res = await buildUnderLease({
    ownerId: ctx.runId,
    tryClaim: async () => {
      const building = await deps.fdb.queryOne<{ id: string; lease_at_ms: number | string | null }>(
        "SELECT id, lease_at_ms FROM base_snapshots WHERE script_hash = $1 AND status = 'building'",
        [hash],
      );
      if (building && building.lease_at_ms && Date.now() - Number(building.lease_at_ms) < 3 * 60_000) {
        return { claimed: false, adopted: false };
      }
      const now = Date.now();
      await deps.fdb.query(
        `INSERT INTO base_snapshots (id, script_hash, image_tag, status, lease_owner, lease_at_ms, created_at_ms, updated_at_ms)
         VALUES ($1, $2, $3, 'building', $4, $5, $6, $7)`,
        [id, hash, imageTag, ctx.runId, now, now, now],
      );
      return { claimed: true, adopted: Boolean(building) };
    },
    heartbeat: async () => {
      await deps.fdb.query("UPDATE base_snapshots SET lease_at_ms = $1 WHERE id = $2", [
        Date.now(),
        id,
      ]);
    },
    build: async () => {
      const sbId = SandboxId.parse(`sb-build-base-${hash}`);
      await deps.sandboxes.create({
        id: sbId,
        name: `build-base-${hash}`,
        role: "builder",
        source: { kind: "base-image", image: deps.baseImageRef },
      });
      try {
        if (fs.existsSync(BASE_SCRIPT_PATH)) {
          await deps.sandboxes.writeFile(sbId, "/tmp/base.sh", fs.readFileSync(BASE_SCRIPT_PATH));
          await deps.sandboxes.exec(
            sbId,
            "chmod +x /tmp/base.sh && /tmp/base.sh install && /tmp/base.sh verify",
            { timeoutMs: 15 * 60_000 },
          );
        }
        await deps.sandboxes.snapshot(sbId, { name: imageTag });
        return imageTag;
      } finally {
        await deps.sandboxes.terminate(sbId);
      }
    },
    finish: async (outcome) => {
      const dur = Date.now() - start;
      if (outcome.ok) {
        await deps.fdb.query(
          "UPDATE base_snapshots SET status = 'ready', duration_ms = $1, updated_at_ms = $2 WHERE id = $3",
          [dur, Date.now(), id],
        );
      } else {
        await deps.fdb.query(
          "UPDATE base_snapshots SET status = 'failed', error = $1, duration_ms = $2, updated_at_ms = $3 WHERE id = $4",
          [outcome.error.slice(0, 1000), dur, Date.now(), id],
        );
      }
    },
  });

  return { imageTag: res?.value ?? null };
}

export async function handleBuildWarmSnapshot(
  deps: WorkerDeps,
  ctx: TaskContext,
  rawArgs: unknown,
): Promise<{ imageTag: string | null }> {
  const { repo, warmKey } = rawArgs as { repo: string; warmKey: string };
  const cap = await deps.sandboxes.capacity();
  if (cap.diskFreePct !== null && cap.diskFreePct < deps.minDiskFreePct) {
    throw new Error(
      `disk_guard: free disk ${cap.diskFreePct.toFixed(1)}% < ${deps.minDiskFreePct}% threshold`,
    );
  }
  const repoHash = crypto.createHash("sha256").update(repo).digest("hex").slice(0, 8);
  const imageTag = `factory-warm:${repoHash}-${warmKey.slice(0, 12)}`;
  const id = `warm_${repoHash}_${Date.now()}`;
  const start = Date.now();

  const res = await buildUnderLease({
    ownerId: ctx.runId,
    tryClaim: async () => {
      const building = await deps.fdb.queryOne<{ id: string; lease_at_ms: number | string | null }>(
        "SELECT id, lease_at_ms FROM warm_snapshots WHERE repo = $1 AND warm_key = $2 AND status = 'building'",
        [repo, warmKey],
      );
      if (building && building.lease_at_ms && Date.now() - Number(building.lease_at_ms) < 3 * 60_000) {
        return { claimed: false, adopted: false };
      }
      const now = Date.now();
      await deps.fdb.query(
        `INSERT INTO warm_snapshots (id, repo, warm_key, image_tag, status, lease_owner, lease_at_ms, created_at_ms, updated_at_ms)
         VALUES ($1, $2, $3, $4, 'building', $5, $6, $7, $8)`,
        [id, repo, warmKey, imageTag, ctx.runId, now, now, now],
      );
      return { claimed: true, adopted: Boolean(building) };
    },
    heartbeat: async () => {
      await deps.fdb.query("UPDATE warm_snapshots SET lease_at_ms = $1 WHERE id = $2", [
        Date.now(),
        id,
      ]);
    },
    build: async () => {
      const baseRow = await deps.fdb.queryOne<{ image_tag: string | null }>(
        "SELECT image_tag FROM base_snapshots WHERE status = 'ready' ORDER BY created_at_ms DESC LIMIT 1",
      );
      const sbId = SandboxId.parse(`sb-warm-${repoHash}`);
      await deps.sandboxes.create({
        id: sbId,
        name: `warm-${repoHash}`,
        role: "builder",
        source: baseRow?.image_tag
          ? { kind: "snapshot", snapshotId: SnapshotId.parse(baseRow.image_tag) }
          : { kind: "base-image", image: deps.baseImageRef },
      });
      try {
        await deps.sandboxes.snapshot(sbId, { name: imageTag });
        return imageTag;
      } finally {
        await deps.sandboxes.terminate(sbId);
      }
    },
    finish: async (outcome) => {
      const dur = Date.now() - start;
      if (outcome.ok) {
        await deps.fdb.transaction(async (tx) => {
          const now = Date.now();
          await tx.query(
            "UPDATE warm_snapshots SET status = 'retired', updated_at_ms = $1 WHERE repo = $2 AND status = 'ready' AND id != $3",
            [now, repo, id],
          );
          await tx.query(
            "UPDATE warm_snapshots SET status = 'ready', duration_ms = $1, updated_at_ms = $2 WHERE id = $3",
            [dur, now, id],
          );
        });
      } else {
        await deps.fdb.query(
          "UPDATE warm_snapshots SET status = 'failed', error = $1, duration_ms = $2, updated_at_ms = $3 WHERE id = $4",
          [outcome.error.slice(0, 1000), dur, Date.now(), id],
        );
      }
    },
  });

  return { imageTag: res?.value ?? null };
}

export async function handleSyncRepo(
  deps: WorkerDeps,
  _ctx: TaskContext,
  rawArgs: unknown,
): Promise<{ found: boolean }> {
  const { repo } = rawArgs as { repo: string };
  if (!deps.gitHost) return { found: false };

  const recipeFile = await deps.gitHost.getFile(repo, ".factory/setup.json", "main");
  const nowMs = Date.now();
  if (!recipeFile) {
    await deps.fdb.query(
      `INSERT INTO repo_recipes (repo, recipe_id, warm_key, found, checked_at_ms)
       VALUES ($1, NULL, NULL, FALSE, $2)
       ON CONFLICT (repo) DO UPDATE SET found = FALSE, checked_at_ms = excluded.checked_at_ms`,
      [repo, nowMs],
    );
    await deps.fdb.query(
      "UPDATE repos SET onboarding_status = 'needs_recipe', updated_at_ms = $1 WHERE full_name = $2",
      [nowMs, repo],
    );
    return { found: false };
  }

  const parsed = parseRecipeJson(recipeFile.content);
  const lockHashes: Record<string, string> = {};
  for (const lf of parsed.warmKey) {
    const f = await deps.gitHost.getFile(repo, lf, "main");
    if (f) lockHashes[lf] = f.sha;
  }
  const warmKey = computeWarmKey(baseScriptHash(), recipeFile.content, lockHashes);
  const recipeId = `rcp_${crypto.randomUUID().slice(0, 8)}`;

  await deps.fdb.transaction(async (tx) => {
    await tx.query(
      "INSERT INTO recipes (id, repo, sha, raw_json, warm_key, created_at_ms) VALUES ($1, $2, $3, $4, $5, $6)",
      [recipeId, repo, recipeFile.sha, recipeFile.content, warmKey, nowMs],
    );
    await tx.query(
      `INSERT INTO repo_recipes (repo, recipe_id, warm_key, found, checked_at_ms)
       VALUES ($1, $2, $3, TRUE, $4)
       ON CONFLICT (repo) DO UPDATE SET
         recipe_id = excluded.recipe_id,
         warm_key = excluded.warm_key,
         found = TRUE,
         checked_at_ms = excluded.checked_at_ms`,
      [repo, recipeId, warmKey, nowMs],
    );
    await tx.query(
      "UPDATE repos SET onboarding_status = 'ready', updated_at_ms = $1 WHERE full_name = $2",
      [nowMs, repo],
    );
  });

  const readyWarm = await deps.fdb.queryOne(
    "SELECT id FROM warm_snapshots WHERE repo = $1 AND warm_key = $2 AND status IN ('ready', 'building')",
    [repo, warmKey],
  );
  if (!readyWarm) {
    await deps.workflows.triggerTask(
      "buildWarmSnapshot",
      { repo, warmKey },
      { idempotencyKey: `warm:${repo}:${warmKey}` },
    );
  }
  return { found: true };
}

export async function handlePollSources(
  deps: WorkerDeps,
): Promise<{ claimed: number; replies: number; stopped: number }> {
  const enabledRepos = (
    await deps.fdb.query<{ full_name: string }>("SELECT full_name FROM repos WHERE enabled = TRUE")
  ).map((r) => r.full_name);
  if (enabledRepos.length === 0) return { claimed: 0, replies: 0, stopped: 0 };

  let claimed = 0;
  let replies = 0;
  let stopped = 0;

  for (const adapter of deps.sources.all()) {
    if (adapter.kind === "dashboard") continue;
    if (!(await adapter.isConfigured())) continue;

    const ready = await adapter.pollReady(enabledRepos);
    for (const ticket of ready) {
      const res = await claimJob(
        deps.fdb,
        ticket,
        `source:${adapter.kind}:${ticket.authorLogin ?? "unknown"}`,
      );
      if (res.kind === "claimed" && !res.duplicate) {
        claimed++;
        await deps.workflows.startJobLifecycle(res.jobId);
      }
    }

    const waitingRows = await deps.fdb.query<{
      id: string;
      source: string;
      external_id: string;
      repo: string;
      stage_at_ms: number | string;
    }>("SELECT id, source, external_id, repo, stage_at_ms FROM jobs WHERE source = $1 AND stage = 'waiting'", [
      adapter.kind,
    ]);

    const incomingReplies = await adapter.pollReplies(
      waitingRows.map((w) => ({
        source: w.source,
        externalId: w.external_id,
        repo: w.repo,
        questionAskedAtIso: new Date(Number(w.stage_at_ms)).toISOString(),
      })),
    );
    for (const reply of incomingReplies) {
      const target = waitingRows.find((w) => w.external_id === reply.externalId);
      if (!target) continue;
      const app = await appendEvent(deps.fdb, {
        stream: `job:${target.id}`,
        idempotencyKey: `reply:${reply.source}:${reply.replyId}`,
        type: "answer.submitted",
        actor: `source:${reply.source}:${reply.author}`,
        payload: { text: reply.text, via: reply.source },
      });
      if (!app.duplicate) {
        replies++;
        await deps.workflows.signalJob(target.id, "poll_reply");
      }
    }

    const activeRows = await deps.fdb.query<{
      id: string;
      source: string;
      external_id: string;
      repo: string;
      active_attempt: number | string;
    }>(
      "SELECT id, source, external_id, repo, active_attempt FROM jobs WHERE source = $1 AND stage NOT IN ('merged', 'failed')",
      [adapter.kind],
    );
    const stops = await adapter.pollStopped(
      activeRows.map((a) => ({ source: a.source, externalId: a.external_id, repo: a.repo })),
    );
    for (const st of stops) {
      const target = activeRows.find((a) => a.external_id === st.externalId);
      if (!target) continue;
      const activeAttempt = Number(target.active_attempt);
      const app = await appendEvent(deps.fdb, {
        stream: `job:${target.id}`,
        idempotencyKey: `stop-req:${target.id}:${activeAttempt}`,
        type: "job.stopped",
        actor: `source:${st.source}:system`,
        payload: { reason: st.reason },
      });
      if (!app.duplicate) {
        stopped++;
        await deps.workflows.signalJob(target.id, "poll_stop");
      }
    }

    const now = Date.now();
    await deps.fdb.query(
      `INSERT INTO source_connections (kind, enabled, config_json, last_poll_at_ms, updated_at_ms)
       VALUES ($1, TRUE, '{}', $2, $3)
       ON CONFLICT (kind) DO UPDATE SET last_poll_at_ms = excluded.last_poll_at_ms, updated_at_ms = excluded.updated_at_ms`,
      [adapter.kind, now, now],
    );
  }

  return { claimed, replies, stopped };
}

export async function handleChatSync(
  deps: WorkerDeps,
  _ctx: TaskContext,
  rawArgs: unknown,
): Promise<{ sent: number }> {
  const args = rawArgs as {
    jobId: string;
    kind: "claimed" | "question" | "pr_review" | "merged" | "failed" | "revert_failed";
    summary: string;
    options?: string[];
  };
  const job = await deps.fdb.queryOne<{
    key: string;
    title: string;
    repo: string;
    pr_url: string | null;
  }>("SELECT key, title, repo, pr_url FROM jobs WHERE id = $1", [args.jobId]);
  if (!job) return { sent: 0 };

  let sent = 0;
  for (const adapter of deps.chat.all()) {
    if (!(await adapter.isConfigured())) continue;
    const ref = await adapter.notifyJobEvent({
      jobId: args.jobId,
      jobKey: job.key,
      title: job.title,
      repo: job.repo,
      kind: args.kind,
      summary: args.summary,
      options: args.options,
      prUrl: job.pr_url,
      jobUrl: `${deps.publicUrl}/jobs/${encodeURIComponent(args.jobId)}`,
      inboxUrl: `${deps.publicUrl}/inbox`,
    });
    if (ref) sent++;
  }
  return { sent };
}

export async function handleSweepSandboxes(
  deps: WorkerDeps,
): Promise<{ terminatedOrphans: number; deletedRetired: number }> {
  const nowMs = Date.now();
  const cap = await deps.sandboxes.capacity().catch(() => null);
  let terminatedOrphans = 0;

  const owned = new Set(
    (
      await deps.fdb.query<{ sandbox_id: string }>(
        "SELECT sandbox_id FROM attempts WHERE sandbox_id IS NOT NULL AND sandbox_state != 'terminated'",
      )
    ).map((r) => r.sandbox_id),
  );
  const live = await deps.sandboxes.list({ role: "job" }).catch(() => []);
  for (const sb of live) {
    if (!owned.has(sb.id) && sb.status !== "terminated") {
      await deps.sandboxes.terminate(sb.id).catch(() => {});
      terminatedOrphans++;
    }
  }

  let deletedRetired = 0;
  const retired = await deps.fdb.query<{ id: string; image_tag: string }>(
    "SELECT id, image_tag FROM warm_snapshots WHERE status = 'retired' AND image_tag IS NOT NULL LIMIT 10",
  );
  for (const img of retired) {
    await deps.sandboxes.deleteSnapshot(SnapshotId.parse(img.image_tag)).catch(() => {});
    await deps.fdb.query("UPDATE warm_snapshots SET status = 'gone', updated_at_ms = $1 WHERE id = $2", [
      nowMs,
      img.id,
    ]);
    deletedRetired++;
  }

  await recordHeartbeat(deps.fdb, "sweep", nowMs, {
    terminatedOrphans,
    deletedRetired,
    activeCount: cap?.activeCount ?? 0,
    stoppedCount: cap?.stoppedCount ?? 0,
    maxConcurrent: cap?.maxConcurrent ?? 0,
    diskFreePct: cap?.diskFreePct ?? null,
  });

  return { terminatedOrphans, deletedRetired };
}

export async function handleRetention(deps: WorkerDeps): Promise<{ archived: number; pruned: number }> {
  const nowMs = Date.now();
  const archiveCutoff = nowMs - deps.archiveAfterDays * 24 * 60 * 60 * 1000;
  const pruneCutoff = nowMs - deps.retentionDays * 24 * 60 * 60 * 1000;

  let archived = 0;
  const toArchive = await deps.fdb.query<{ id: string }>(
    `SELECT id FROM jobs
     WHERE stage IN ('merged', 'failed')
       AND archived_at_ms IS NULL
       AND finished_at_ms IS NOT NULL
       AND finished_at_ms < $1
     LIMIT 50`,
    [archiveCutoff],
  );
  for (const row of toArchive) {
    await appendEvent(deps.fdb, {
      stream: `job:${row.id}`,
      idempotencyKey: `archive:${row.id}`,
      type: "job.archived",
      actor: "factory",
      payload: { archivedAtMs: nowMs },
    });
    archived++;
  }

  let pruned = 0;
  const toPrune = await deps.fdb.query<{
    id: string;
    source: string;
    external_id: string;
    repo: string;
    title: string;
    harness: string;
    model: string | null;
    stage: string;
    active_attempt: number | string;
    pr_number: number | string | null;
    pr_url: string | null;
    stop_reason: string | null;
    claimed_at_ms: number | string;
    finished_at_ms: number | string | null;
    archived_at_ms: number | string | null;
  }>("SELECT * FROM jobs WHERE archived_at_ms IS NOT NULL AND archived_at_ms < $1 LIMIT 50", [
    pruneCutoff,
  ]);

  for (const job of toPrune) {
    await deps.fdb.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO pruned_jobs (
           id, source, external_id, repo, title, harness, model, stage, attempts,
           pr_number, pr_url, stop_reason, claimed_at_ms, finished_at_ms, archived_at_ms, pruned_at_ms
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         ON CONFLICT (id) DO NOTHING`,
        [
          job.id,
          job.source,
          job.external_id,
          job.repo,
          job.title,
          job.harness,
          job.model,
          job.stage,
          Number(job.active_attempt),
          job.pr_number === null ? null : Number(job.pr_number),
          job.pr_url,
          job.stop_reason,
          Number(job.claimed_at_ms),
          job.finished_at_ms === null ? null : Number(job.finished_at_ms),
          job.archived_at_ms === null ? null : Number(job.archived_at_ms),
          nowMs,
        ],
      );
      const turns = await tx.query<{
        id: string;
        attempt: number | string;
        n: number | string;
        kind: string;
        harness: string;
        model: string | null;
        outcome: string | null;
        started_at_ms: number | string;
        ended_at_ms: number | string | null;
        cost_usd: string | null;
        input_tokens: number | string;
        output_tokens: number | string;
        cache_read_tokens: number | string;
        cache_write_tokens: number | string;
      }>("SELECT * FROM turns WHERE job_id = $1", [job.id]);

      for (const t of turns) {
        await tx.query(
          `INSERT INTO pruned_turns (
             id, job_id, attempt, n, kind, repo, harness, model, outcome,
             started_at_ms, ended_at_ms, cost_usd, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
           ON CONFLICT (id) DO NOTHING`,
          [
            t.id,
            job.id,
            Number(t.attempt),
            Number(t.n),
            t.kind,
            job.repo,
            t.harness,
            t.model,
            t.outcome,
            Number(t.started_at_ms),
            t.ended_at_ms === null ? null : Number(t.ended_at_ms),
            t.cost_usd,
            Number(t.input_tokens),
            Number(t.output_tokens),
            Number(t.cache_read_tokens),
            Number(t.cache_write_tokens),
          ],
        );
      }

      await tx.query(
        "DELETE FROM events WHERE stream = $1 OR stream LIKE $2 OR stream LIKE $3",
        [`job:${job.id}`, `attempt:${job.id}#%`, `command:${job.id}#%`],
      );
      for (const t of turns) {
        await tx.query("DELETE FROM events WHERE stream = $1", [`turn:${t.id}`]);
      }
      await tx.query("DELETE FROM merges WHERE job_id = $1", [job.id]);
      await tx.query("DELETE FROM commands WHERE job_id = $1", [job.id]);
      await tx.query("DELETE FROM turns WHERE job_id = $1", [job.id]);
      await tx.query("DELETE FROM attempts WHERE job_id = $1", [job.id]);
      await tx.query("DELETE FROM jobs WHERE id = $1", [job.id]);
    });
    pruned++;
  }

  return { archived, pruned };
}

export async function handleReconcile(
  deps: WorkerDeps,
  _ctx: TaskContext,
  rawArgs: unknown,
): Promise<{ ensured: number }> {
  const { epochMinute } = (rawArgs as { epochMinute?: number }) ?? {};
  const nowMs = Date.now();
  const minute = epochMinute ?? Math.floor(nowMs / 60_000);

  // Safety-net: ensure every non-terminal job has an active durable jobLifecycle workflow.
  // Hatchet's status-based idempotency makes this a cheap no-op for jobs already running.
  const activeJobs = await listActiveJobIds(deps.fdb);
  let ensured = 0;
  for (const job of activeJobs) {
    const res = await deps.workflows.startJobLifecycle(job.id).catch(() => null);
    if (res && !res.duplicate) ensured++;
  }

  const [cap, dbSizeBytes, metrics] = await Promise.all([
    deps.sandboxes.capacity().catch(() => null),
    deps.fdb.databaseSizeBytes().catch(() => 0),
    deps.workflows.getHealthMetrics().catch(() => null),
  ]);

  await recordHeartbeat(deps.fdb, "reconcile", nowMs, {
    minute,
    ensured,
    pendingTasks: metrics?.pendingTasks ?? 0,
    diskFreePct: cap?.diskFreePct ?? null,
    dbSizeBytes,
    steps: metrics?.failedSteps ?? [],
  });

  return { ensured };
}
