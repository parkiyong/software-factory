import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { computeWarmKey, parseRecipeJson, SandboxId, SnapshotId } from "@factory/core";
import { appendEvent, claimDueWakes, recordHeartbeat } from "@factory/db";
import type { TaskContext } from "@factory/queue";
import { buildUnderLease } from "@factory/sandbox";
import { claimJob } from "@factory/sources";
import type { WorkerDeps } from "../services.js";

const BASE_SCRIPT_PATH = path.resolve(import.meta.dirname, "../../../../packages/sandbox/provision/base.sh");

function baseScriptHash(): string {
  if (!fs.existsSync(BASE_SCRIPT_PATH)) return "missing-script";
  return crypto.createHash("sha256").update(fs.readFileSync(BASE_SCRIPT_PATH)).digest("hex").slice(0, 12);
}

export async function handleBuildBaseSnapshot(deps: WorkerDeps, ctx: TaskContext): Promise<{ imageTag: string | null }> {
  const cap = await deps.sandboxes.capacity();
  if (cap.diskFreePct !== null && cap.diskFreePct < deps.minDiskFreePct) {
    throw new Error(`disk_guard: free disk ${cap.diskFreePct.toFixed(1)}% < ${deps.minDiskFreePct}% threshold`);
  }
  const hash = baseScriptHash();
  const imageTag = `factory-base:${hash}`;
  const id = `base_${hash}_${Date.now()}`;
  const start = Date.now();

  const res = await buildUnderLease({
    ownerId: ctx.runId,
    tryClaim: async () => {
      const building = deps.fdb.sqlite
        .prepare("SELECT id, lease_at_ms FROM base_snapshots WHERE script_hash = ? AND status = 'building'")
        .get(hash) as { id: string; lease_at_ms: number | null } | undefined;
      if (building && building.lease_at_ms && Date.now() - building.lease_at_ms < 3 * 60_000) {
        return { claimed: false, adopted: false };
      }
      deps.fdb.sqlite
        .prepare(
          "INSERT INTO base_snapshots (id, script_hash, image_tag, status, lease_owner, lease_at_ms, created_at_ms, updated_at_ms) VALUES (?, ?, ?, 'building', ?, ?, ?, ?)",
        )
        .run(id, hash, imageTag, ctx.runId, Date.now(), Date.now(), Date.now());
      return { claimed: true, adopted: Boolean(building) };
    },
    heartbeat: async () => {
      deps.fdb.sqlite.prepare("UPDATE base_snapshots SET lease_at_ms = ? WHERE id = ?").run(Date.now(), id);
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
          await deps.sandboxes.exec(sbId, "chmod +x /tmp/base.sh && /tmp/base.sh install && /tmp/base.sh verify", {
            timeoutMs: 15 * 60_000,
          });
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
        deps.fdb.sqlite
          .prepare("UPDATE base_snapshots SET status = 'ready', duration_ms = ?, updated_at_ms = ? WHERE id = ?")
          .run(dur, Date.now(), id);
      } else {
        deps.fdb.sqlite
          .prepare("UPDATE base_snapshots SET status = 'failed', error = ?, duration_ms = ?, updated_at_ms = ? WHERE id = ?")
          .run(outcome.error.slice(0, 1000), dur, Date.now(), id);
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
    throw new Error(`disk_guard: free disk ${cap.diskFreePct.toFixed(1)}% < ${deps.minDiskFreePct}% threshold`);
  }
  const repoHash = crypto.createHash("sha256").update(repo).digest("hex").slice(0, 8);
  const imageTag = `factory-warm:${repoHash}-${warmKey.slice(0, 12)}`;
  const id = `warm_${repoHash}_${Date.now()}`;
  const start = Date.now();

  const res = await buildUnderLease({
    ownerId: ctx.runId,
    tryClaim: async () => {
      const building = deps.fdb.sqlite
        .prepare("SELECT id, lease_at_ms FROM warm_snapshots WHERE repo = ? AND warm_key = ? AND status = 'building'")
        .get(repo, warmKey) as { id: string; lease_at_ms: number | null } | undefined;
      if (building && building.lease_at_ms && Date.now() - building.lease_at_ms < 3 * 60_000) {
        return { claimed: false, adopted: false };
      }
      deps.fdb.sqlite
        .prepare(
          "INSERT INTO warm_snapshots (id, repo, warm_key, image_tag, status, lease_owner, lease_at_ms, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, 'building', ?, ?, ?, ?)",
        )
        .run(id, repo, warmKey, imageTag, ctx.runId, Date.now(), Date.now(), Date.now());
      return { claimed: true, adopted: Boolean(building) };
    },
    heartbeat: async () => {
      deps.fdb.sqlite.prepare("UPDATE warm_snapshots SET lease_at_ms = ? WHERE id = ?").run(Date.now(), id);
    },
    build: async () => {
      const baseRow = deps.fdb.sqlite
        .prepare("SELECT image_tag FROM base_snapshots WHERE status = 'ready' ORDER BY created_at_ms DESC LIMIT 1")
        .get() as { image_tag: string | null } | undefined;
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
        deps.fdb.runImmediate(() => {
          deps.fdb.sqlite
            .prepare("UPDATE warm_snapshots SET status = 'retired', updated_at_ms = ? WHERE repo = ? AND status = 'ready' AND id != ?")
            .run(Date.now(), repo, id);
          deps.fdb.sqlite
            .prepare("UPDATE warm_snapshots SET status = 'ready', duration_ms = ?, updated_at_ms = ? WHERE id = ?")
            .run(dur, Date.now(), id);
        });
      } else {
        deps.fdb.sqlite
          .prepare("UPDATE warm_snapshots SET status = 'failed', error = ?, duration_ms = ?, updated_at_ms = ? WHERE id = ?")
          .run(outcome.error.slice(0, 1000), dur, Date.now(), id);
      }
    },
  });

  return { imageTag: res?.value ?? null };
}

export async function handleSyncRepo(deps: WorkerDeps, _ctx: TaskContext, rawArgs: unknown): Promise<{ found: boolean }> {
  const { repo } = rawArgs as { repo: string };
  if (!deps.gitHost) return { found: false };

  const recipeFile = await deps.gitHost.getFile(repo, ".factory/setup.json", "main");
  const nowMs = Date.now();
  if (!recipeFile) {
    deps.fdb.sqlite
      .prepare(
        `INSERT INTO repo_recipes (repo, recipe_id, warm_key, found, checked_at_ms) VALUES (?, NULL, NULL, 0, ?)
         ON CONFLICT (repo) DO UPDATE SET found = 0, checked_at_ms = excluded.checked_at_ms`,
      )
      .run(repo, nowMs);
    deps.fdb.sqlite
      .prepare("UPDATE repos SET onboarding_status = 'needs_recipe', updated_at_ms = ? WHERE full_name = ?")
      .run(nowMs, repo);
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

  deps.fdb.runImmediate(() => {
    deps.fdb.sqlite
      .prepare("INSERT INTO recipes (id, repo, sha, raw_json, warm_key, created_at_ms) VALUES (?, ?, ?, ?, ?, ?)")
      .run(recipeId, repo, recipeFile.sha, recipeFile.content, warmKey, nowMs);
    deps.fdb.sqlite
      .prepare(
        `INSERT INTO repo_recipes (repo, recipe_id, warm_key, found, checked_at_ms) VALUES (?, ?, ?, 1, ?)
         ON CONFLICT (repo) DO UPDATE SET recipe_id = excluded.recipe_id, warm_key = excluded.warm_key, found = 1, checked_at_ms = excluded.checked_at_ms`,
      )
      .run(repo, recipeId, warmKey, nowMs);
    deps.fdb.sqlite
      .prepare("UPDATE repos SET onboarding_status = 'ready', updated_at_ms = ? WHERE full_name = ?")
      .run(nowMs, repo);
  });

  const readyWarm = deps.fdb.sqlite
    .prepare("SELECT id FROM warm_snapshots WHERE repo = ? AND warm_key = ? AND status IN ('ready', 'building')")
    .get(repo, warmKey);
  if (!readyWarm) {
    await deps.queue.start("buildWarmSnapshot", { repo, warmKey }, `warm:${repo}:${warmKey}`);
  }
  return { found: true };
}

export async function handlePollSources(deps: WorkerDeps): Promise<{ claimed: number; replies: number; stopped: number }> {
  const enabledRepos = (
    deps.fdb.sqlite.prepare("SELECT full_name FROM repos WHERE enabled = 1").all() as Array<{ full_name: string }>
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
      const res = claimJob(deps.fdb, ticket, `source:${adapter.kind}:${ticket.authorLogin ?? "unknown"}`);
      if (res.kind === "claimed" && !res.duplicate) {
        claimed++;
        await deps.queue.start("advanceJob", { jobId: res.jobId }, `adv:${res.jobId}:poll`);
      }
    }

    const waitingRows = deps.fdb.sqlite
      .prepare("SELECT id, source, external_id, repo, stage_at_ms FROM jobs WHERE source = ? AND stage = 'waiting'")
      .all(adapter.kind) as Array<{ id: string; source: string; external_id: string; repo: string; stage_at_ms: number }>;

    const incomingReplies = await adapter.pollReplies(
      waitingRows.map((w) => ({
        source: w.source,
        externalId: w.external_id,
        repo: w.repo,
        questionAskedAtIso: new Date(w.stage_at_ms).toISOString(),
      })),
    );
    for (const reply of incomingReplies) {
      const target = waitingRows.find((w) => w.external_id === reply.externalId);
      if (!target) continue;
      const app = appendEvent(deps.fdb, {
        stream: `job:${target.id}`,
        idempotencyKey: `reply:${reply.source}:${reply.replyId}`,
        type: "answer.submitted",
        actor: `source:${reply.source}:${reply.author}`,
        payload: { text: reply.text, via: reply.source },
      });
      if (!app.duplicate) {
        replies++;
        await deps.queue.start("advanceJob", { jobId: target.id }, `adv:${target.id}:reply:${reply.replyId}`);
      }
    }

    const activeRows = deps.fdb.sqlite
      .prepare("SELECT id, source, external_id, repo, active_attempt FROM jobs WHERE source = ? AND stage NOT IN ('merged', 'failed')")
      .all(adapter.kind) as Array<{ id: string; source: string; external_id: string; repo: string; active_attempt: number }>;
    const stops = await adapter.pollStopped(
      activeRows.map((a) => ({ source: a.source, externalId: a.external_id, repo: a.repo })),
    );
    for (const st of stops) {
      const target = activeRows.find((a) => a.external_id === st.externalId);
      if (!target) continue;
      const app = appendEvent(deps.fdb, {
        stream: `job:${target.id}`,
        idempotencyKey: `stop-req:${target.id}:${target.active_attempt}`,
        type: "job.stopped",
        actor: `source:${st.source}:system`,
        payload: { reason: st.reason },
      });
      if (!app.duplicate) {
        stopped++;
        await deps.queue.start("advanceJob", { jobId: target.id }, `adv:${target.id}:stop:${target.active_attempt}`);
      }
    }

    deps.fdb.sqlite
      .prepare(
        `INSERT INTO source_connections (kind, enabled, config_json, last_poll_at_ms, updated_at_ms)
         VALUES (?, 1, '{}', ?, ?)
         ON CONFLICT (kind) DO UPDATE SET last_poll_at_ms = excluded.last_poll_at_ms, updated_at_ms = excluded.updated_at_ms`,
      )
      .run(adapter.kind, Date.now(), Date.now());
  }

  return { claimed, replies, stopped };
}

export async function handleChatSync(deps: WorkerDeps, _ctx: TaskContext, rawArgs: unknown): Promise<{ sent: number }> {
  const args = rawArgs as {
    jobId: string;
    kind: "claimed" | "question" | "pr_review" | "merged" | "failed" | "revert_failed";
    summary: string;
    options?: string[];
  };
  const job = deps.fdb.sqlite.prepare("SELECT key, title, repo, pr_url FROM jobs WHERE id = ?").get(args.jobId) as
    | { key: string; title: string; repo: string; pr_url: string | null }
    | undefined;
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

export async function handleRetention(deps: WorkerDeps): Promise<{ archived: number; pruned: number }> {
  const nowMs = Date.now();
  const archiveCutoff = nowMs - deps.archiveAfterDays * 24 * 60 * 60 * 1000;
  const pruneCutoff = nowMs - deps.retentionDays * 24 * 60 * 60 * 1000;

  let archived = 0;
  const toArchive = deps.fdb.sqlite
    .prepare(
      "SELECT id FROM jobs WHERE stage IN ('merged', 'failed') AND archived_at_ms IS NULL AND finished_at_ms IS NOT NULL AND finished_at_ms < ? LIMIT 50",
    )
    .all(archiveCutoff) as Array<{ id: string }>;
  for (const row of toArchive) {
    appendEvent(deps.fdb, {
      stream: `job:${row.id}`,
      idempotencyKey: `archive:${row.id}`,
      type: "job.archived",
      actor: "factory",
      payload: { archivedAtMs: nowMs },
    });
    archived++;
  }

  let pruned = 0;
  const toPrune = deps.fdb.sqlite
    .prepare("SELECT * FROM jobs WHERE archived_at_ms IS NOT NULL AND archived_at_ms < ? LIMIT 50")
    .all(pruneCutoff) as Array<{
    id: string;
    source: string;
    external_id: string;
    repo: string;
    title: string;
    harness: string;
    model: string | null;
    stage: string;
    active_attempt: number;
    pr_number: number | null;
    pr_url: string | null;
    stop_reason: string | null;
    claimed_at_ms: number;
    finished_at_ms: number | null;
    archived_at_ms: number | null;
  }>;

  for (const job of toPrune) {
    deps.fdb.runImmediate(() => {
      deps.fdb.sqlite
        .prepare(
          `INSERT INTO pruned_jobs (id, source, external_id, repo, title, harness, model, stage, attempts, pr_number, pr_url, stop_reason, claimed_at_ms, finished_at_ms, archived_at_ms, pruned_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO NOTHING`,
        )
        .run(
          job.id,
          job.source,
          job.external_id,
          job.repo,
          job.title,
          job.harness,
          job.model,
          job.stage,
          job.active_attempt,
          job.pr_number,
          job.pr_url,
          job.stop_reason,
          job.claimed_at_ms,
          job.finished_at_ms,
          job.archived_at_ms,
          nowMs,
        );
      const turns = deps.fdb.sqlite
        .prepare("SELECT * FROM turns WHERE job_id = ?")
        .all(job.id) as Array<{
        id: string;
        attempt: number;
        n: number;
        kind: string;
        harness: string;
        model: string | null;
        outcome: string | null;
        started_at_ms: number;
        ended_at_ms: number | null;
        cost_usd: string | null;
        input_tokens: number;
        output_tokens: number;
        cache_read_tokens: number;
        cache_write_tokens: number;
      }>;
      for (const t of turns) {
        deps.fdb.sqlite
          .prepare(
            `INSERT INTO pruned_turns (id, job_id, attempt, n, kind, repo, harness, model, outcome, started_at_ms, ended_at_ms, cost_usd, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO NOTHING`,
          )
          .run(
            t.id,
            job.id,
            t.attempt,
            t.n,
            t.kind,
            job.repo,
            t.harness,
            t.model,
            t.outcome,
            t.started_at_ms,
            t.ended_at_ms,
            t.cost_usd,
            t.input_tokens,
            t.output_tokens,
            t.cache_read_tokens,
            t.cache_write_tokens,
          );
      }
      deps.fdb.sqlite.prepare("DELETE FROM events WHERE stream = ? OR stream LIKE ? OR stream LIKE ?").run(
        `job:${job.id}`,
        `attempt:${job.id}#%`,
        `command:${job.id}#%`,
      );
      for (const t of turns) {
        deps.fdb.sqlite.prepare("DELETE FROM events WHERE stream = ?").run(`turn:${t.id}`);
      }
      deps.fdb.sqlite.prepare("DELETE FROM merges WHERE job_id = ?").run(job.id);
      deps.fdb.sqlite.prepare("DELETE FROM commands WHERE job_id = ?").run(job.id);
      deps.fdb.sqlite.prepare("DELETE FROM turns WHERE job_id = ?").run(job.id);
      deps.fdb.sqlite.prepare("DELETE FROM attempts WHERE job_id = ?").run(job.id);
      deps.fdb.sqlite.prepare("DELETE FROM job_wakes WHERE job_id = ?").run(job.id);
      deps.fdb.sqlite.prepare("DELETE FROM jobs WHERE id = ?").run(job.id);
    });
    pruned++;
  }

  deps.queue.pruneOldRuns(nowMs - 7 * 24 * 60 * 60 * 1000);
  deps.fdb.walCheckpoint("PASSIVE");
  return { archived, pruned };
}

export async function handleReconcile(deps: WorkerDeps, _ctx: TaskContext, rawArgs: unknown): Promise<{ kicked: number }> {
  const { epochMinute } = (rawArgs as { epochMinute?: number }) ?? {};
  const nowMs = Date.now();
  const minute = epochMinute ?? Math.floor(nowMs / 60_000);

  const dueIds = claimDueWakes(deps.fdb, nowMs, 38);
  for (const jobId of dueIds) {
    await deps.queue.start("advanceJob", { jobId }, `adv:${jobId}:m${minute}`);
  }

  const cap = await deps.sandboxes.capacity().catch(() => null);
  let terminatedOrphans = 0;

  // Every 10 minutes: sweep orphan sandboxes and delete retired warm snapshots.
  if (minute % 10 === 0) {
    const owned = new Set(
      (
        deps.fdb.sqlite
          .prepare("SELECT sandbox_id FROM attempts WHERE sandbox_id IS NOT NULL AND sandbox_state != 'terminated'")
          .all() as Array<{ sandbox_id: string }>
      ).map((r) => r.sandbox_id),
    );
    const live = await deps.sandboxes.list({ role: "job" }).catch(() => []);
    for (const sb of live) {
      if (!owned.has(sb.id) && sb.status !== "terminated") {
        await deps.sandboxes.terminate(sb.id).catch(() => {});
        terminatedOrphans++;
      }
    }
    const retired = deps.fdb.sqlite
      .prepare("SELECT id, image_tag FROM warm_snapshots WHERE status = 'retired' AND image_tag IS NOT NULL LIMIT 10")
      .all() as Array<{ id: string; image_tag: string }>;
    for (const img of retired) {
      await deps.sandboxes.deleteSnapshot(SnapshotId.parse(img.image_tag)).catch(() => {});
      deps.fdb.sqlite.prepare("UPDATE warm_snapshots SET status = 'gone', updated_at_ms = ? WHERE id = ?").run(nowMs, img.id);
    }
    recordHeartbeat(deps.fdb, "sweep", nowMs, {
      terminatedOrphans,
      activeCount: cap?.activeCount ?? 0,
      stoppedCount: cap?.stoppedCount ?? 0,
      maxConcurrent: cap?.maxConcurrent ?? 0,
      diskFreePct: cap?.diskFreePct ?? null,
    });
  }

  // Every 2 minutes: poll configured issue sources.
  if (minute % 2 === 0) {
    await deps.queue.start("pollSources", {}, `poll:${minute}`);
  }

  // Hourly at minute % 60 === 2: retention + SQLite WAL passive checkpoint.
  if (minute % 60 === 2) {
    await deps.queue.start("retention", {}, `retention:${minute}`);
  }

  let sqliteSizeBytes = 0;
  let walSizeBytes = 0;
  if (deps.fdb.path !== ":memory:") {
    try {
      if (fs.existsSync(deps.fdb.path)) sqliteSizeBytes = fs.statSync(deps.fdb.path).size;
      if (fs.existsSync(`${deps.fdb.path}-wal`)) walSizeBytes = fs.statSync(`${deps.fdb.path}-wal`).size;
    } catch {
      // ignore
    }
  }

  recordHeartbeat(deps.fdb, "reconcile", nowMs, {
    minute,
    kicked: dueIds.length,
    pendingTasks: deps.queue.pendingCount(),
    diskFreePct: cap?.diskFreePct ?? null,
    sqliteSizeBytes,
    walSizeBytes,
    steps: [],
  });

  return { kicked: dueIds.length };
}
