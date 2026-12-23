import crypto from "node:crypto";
import {
  branchNameOf,
  decideStage,
  HarnessId,
  JobId,
  nextJobStep,
  SandboxId,
  SnapshotId,
  Stage,
  TurnId,
  turnPrompt,
  type AutonomyMode,
  type JobProgress,
  type MergeAssessment,
  type TurnKind,
} from "@factory/core";
import {
  appendEvent,
  appendTurnLines,
  scheduleJobWake,
  streamHeadVersion,
} from "@factory/db";
import {
  isGithubWorkflowPath,
  reencodePng,
  sanitizePrText,
  scanSecrets,
  type EvidenceUploadFile,
} from "@factory/git-host";
import type { TaskContext } from "@factory/queue";
import { parseLine } from "@factory/events";
import type { WorkerDeps } from "../services.js";

function loadJobProgress(deps: WorkerDeps, jobId: string): JobProgress | null {
  const job = deps.fdb.sqlite.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) as
    | {
        id: string;
        key: string;
        stage: string;
        active_attempt: number;
        driver: string | null;
        stop_reason: string | null;
        stage_cause: string | null;
        pr_number: number | null;
        pr_head_sha: string | null;
        ci_state: string;
        revert_status: string | null;
        commands_unpushed: number;
        finished_at_ms: number | null;
        repo: string;
      }
    | undefined;
  if (!job) return null;

  const attempt = deps.fdb.sqlite
    .prepare("SELECT * FROM attempts WHERE job_id = ? AND attempt = ?")
    .get(jobId, job.active_attempt) as
    | {
        sandbox_id: string | null;
        sandbox_state: string;
        pr_number: number | null;
        head_sha: string | null;
        checks_status: string | null;
      }
    | undefined;

  const latestTurn = deps.fdb.sqlite
    .prepare("SELECT * FROM turns WHERE job_id = ? AND attempt = ? ORDER BY n DESC LIMIT 1")
    .get(jobId, job.active_attempt) as
    | {
        id: string;
        kind: string;
        status: string;
        run_id: string | null;
        generation: number;
        assessment_json: string | null;
      }
    | undefined;

  let runStatus: "pending" | "running" | "succeeded" | "failed" | "canceled" | "missing" = "missing";
  if (latestTurn?.run_id) {
    const r = deps.fdb.sqlite
      .prepare("SELECT status FROM task_runs WHERE id = ?")
      .get(latestTurn.run_id) as { status: string } | undefined;
    if (r) runStatus = r.status as typeof runStatus;
  }

  const prRequestedRow = deps.fdb.sqlite
    .prepare("SELECT stream FROM events WHERE type = 'pr.requested' AND stream IN (SELECT 'turn:' || id FROM turns WHERE job_id = ? AND attempt = ?) ORDER BY seq DESC LIMIT 1")
    .get(jobId, job.active_attempt) as { stream: string } | undefined;
  const prRequestedForTurn = prRequestedRow ? TurnId.parse(prRequestedRow.stream.replace(/^turn:/, "")) : null;

  const prOpenedRow = deps.fdb.sqlite
    .prepare("SELECT payload_json FROM events WHERE type = 'pr.opened' AND stream = ? ORDER BY seq DESC LIMIT 1")
    .get(`attempt:${jobId}#${job.active_attempt}`) as { payload_json: string } | undefined;
  const prOpenedForTurn = prOpenedRow
    ? TurnId.parse((JSON.parse(prOpenedRow.payload_json) as { turnId: string }).turnId)
    : null;

  const repoRow = deps.fdb.sqlite
    .prepare("SELECT autonomy, require_review FROM repos WHERE full_name = ?")
    .get(job.repo) as { autonomy: string; require_review: number } | undefined;
  const autonomy = (repoRow?.autonomy ?? "merge_when_confident") as AutonomyMode;

  const hasEvent = (key: string) =>
    deps.fdb.sqlite.prepare("SELECT 1 FROM events WHERE idempotency_key = ?").get(key) !== undefined;

  const pendingAnswer =
    job.stage === "waiting" &&
    deps.fdb.sqlite
      .prepare("SELECT seq FROM events WHERE stream = ? AND type = 'answer.submitted' ORDER BY seq DESC LIMIT 1")
      .get(`job:${jobId}`) !== undefined &&
    deps.fdb.sqlite
      .prepare(
        "SELECT 1 FROM turns WHERE job_id = ? AND attempt = ? AND kind = 'answer' AND started_at_ms >= (SELECT COALESCE(MAX(created_at_ms), 0) FROM events WHERE stream = ? AND type = 'answer.submitted')",
      )
      .get(jobId, job.active_attempt, `job:${jobId}`) === undefined;

  const pendingSteer =
    deps.fdb.sqlite
      .prepare("SELECT seq FROM events WHERE stream = ? AND type = 'steer.requested' ORDER BY seq DESC LIMIT 1")
      .get(`job:${jobId}`) !== undefined &&
    deps.fdb.sqlite
      .prepare(
        "SELECT 1 FROM turns WHERE job_id = ? AND attempt = ? AND kind = 'steer' AND started_at_ms >= (SELECT COALESCE(MAX(created_at_ms), 0) FROM events WHERE stream = ? AND type = 'steer.requested')",
      )
      .get(jobId, job.active_attempt, `job:${jobId}`) === undefined;

  const handbackRow = deps.fdb.sqlite
    .prepare("SELECT payload_json, created_at_ms FROM events WHERE stream = ? AND type = 'job.handed_back' ORDER BY seq DESC LIMIT 1")
    .get(`job:${jobId}`) as { payload_json: string; created_at_ms: number } | undefined;
  const pendingHandbackTurn =
    Boolean(handbackRow && (JSON.parse(handbackRow.payload_json) as { startsTurn?: boolean }).startsTurn) &&
    deps.fdb.sqlite
      .prepare("SELECT 1 FROM turns WHERE job_id = ? AND attempt = ? AND kind = 'handback' AND started_at_ms >= ?")
      .get(jobId, job.active_attempt, handbackRow?.created_at_ms ?? 0) === undefined;

  const assessment: MergeAssessment | null = latestTurn?.assessment_json
    ? (JSON.parse(latestTurn.assessment_json) as MergeAssessment)
    : null;

  const stage = Stage.parse(job.stage);
  const prHeadSha = attempt?.head_sha ?? job.pr_head_sha;
  const ciStatus =
    job.ci_state === "green" || job.ci_state === "failed" || job.ci_state === "pending"
      ? job.ci_state
      : "unknown";

  return {
    jobId: JobId.parse(job.id),
    stage,
    attempt: job.active_attempt,
    stopRequested: hasEvent(`stop-req:${jobId}:${job.active_attempt}`),
    takenOver: job.driver !== null,
    activeTurn: latestTurn
      ? {
          id: TurnId.parse(latestTurn.id),
          kind: latestTurn.kind as TurnKind,
          status: latestTurn.status as "pending" | "running" | "finished",
          runStatus,
          revivals: latestTurn.generation,
        }
      : null,
    pendingAnswer,
    pendingSteer,
    pendingHandbackTurn,
    retryRequested: hasEvent(`retry-req:${jobId}:${job.active_attempt + 1}`),
    prRequestedForTurn,
    prOpenedForTurn,
    prNumber: attempt?.pr_number ?? job.pr_number,
    prHeadSha,
    prState: stage === "merged" ? "merged" : (attempt?.pr_number ?? job.pr_number) ? "open" : "none",
    checksStartedForSha:
      prHeadSha && hasEvent(`checks-start:${jobId}:${job.active_attempt}:${prHeadSha}`) ? prHeadSha : null,
    checksFinishedForSha:
      prHeadSha && attempt?.checks_status ? prHeadSha : null,
    ciStatus,
    hasConflict: false,
    reviewRequestedChanges: false,
    ciFixAttempts: (
      deps.fdb.sqlite
        .prepare("SELECT COUNT(*) AS c FROM turns WHERE job_id = ? AND attempt = ? AND kind = 'ci_fix'")
        .get(jobId, job.active_attempt) as { c: number }
    ).c,
    maxCiFixAttempts: 3,
    autonomy,
    assessment,
    mergeChecks: {
      prOpen: (attempt?.pr_number ?? job.pr_number) !== null && stage !== "merged",
      headShaMatches: Boolean(prHeadSha),
      githubChecksGreen: ciStatus === "green",
      recipeChecksPassed: attempt?.checks_status === "passed" || attempt?.checks_status === null,
      mergeableClean: true,
      requiredReviewMet: !(repoRow?.require_review === 1),
      takenOver: job.driver !== null,
      unpushedCommands: job.commands_unpushed,
    },
    sandboxId: attempt?.sandbox_id ? SandboxId.parse(attempt.sandbox_id) : null,
    sandboxState: (attempt?.sandbox_state ?? "none") as JobProgress["sandboxState"],
    failedAtMs: stage === "failed" ? job.finished_at_ms : null,
    postMergeWatch: (job.revert_status as JobProgress["postMergeWatch"]) ?? "none",
    claimAnnounced: hasEvent(`claim-announced:${jobId}`),
    doneAnnounced: hasEvent(`done-announced:${jobId}`),
    failureAnnounced: hasEvent(`failure-announced:${jobId}:${job.active_attempt}`),
  };
}

function transitionStage(
  deps: WorkerDeps,
  jobId: string,
  from: Stage,
  to: Stage,
  cause: Parameters<typeof decideStage>[2],
  idempotencyKey: string,
  summary?: string,
): void {
  const decision = decideStage(from, to, cause);
  if (decision.kind !== "apply") return;
  appendEvent(deps.fdb, {
    stream: `job:${jobId}`,
    idempotencyKey,
    type: "job.stage_changed",
    actor: "factory",
    payload: { from, to, cause, ...(summary ? { summary } : {}) },
  });
}

export async function handleAdvanceJob(deps: WorkerDeps, _ctx: TaskContext, rawArgs: unknown): Promise<{ steps: number }> {
  const { jobId } = rawArgs as { jobId: string };
  let steps = 0;

  for (; steps < 20; steps++) {
    const p = loadJobProgress(deps, jobId);
    if (!p) return { steps };
    const nowMs = Date.now();
    const step = nextJobStep(p, nowMs);

    if (step.kind === "wait") {
      scheduleJobWake(deps.fdb, jobId, nowMs + step.wakeAfterMs, step.reason);
      return { steps };
    }

    const jobRow = deps.fdb.sqlite.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) as {
      key: string;
      repo: string;
      source: string;
      external_id: string;
      source_url: string | null;
      title: string;
      harness: string;
      model: string | null;
      branch: string;
      pr_number: number | null;
      pr_url: string | null;
      pr_head_sha: string | null;
      stop_reason: string | null;
    };

    const source = deps.sources.get(jobRow.source);
    const ticketRef = {
      source: jobRow.source,
      externalId: jobRow.external_id,
      repo: jobRow.repo,
      url: jobRow.source_url,
    };

    switch (step.kind) {
      case "announce_claim": {
        if (source) {
          await source.announceClaim(ticketRef, `${deps.publicUrl}/jobs/${encodeURIComponent(jobId)}`, `claim:${jobId}`);
        }
        appendEvent(deps.fdb, {
          stream: `job:${jobId}`,
          idempotencyKey: `claim-announced:${jobId}`,
          type: "delivery.recorded",
          actor: "factory",
          payload: { source: jobRow.source, deliveryId: `claim:${jobId}`, event: "claim_announced", accepted: true },
        });
        await deps.queue.start(
          "chatSync",
          { jobId, kind: "claimed", summary: "Job queued and starting sandbox." },
          `chat:claimed:${jobId}`,
        );
        break;
      }
      case "stop_active_turn": {
        const turnRow = deps.fdb.sqlite.prepare("SELECT run_id FROM turns WHERE id = ?").get(step.turnId) as
          | { run_id: string | null }
          | undefined;
        if (turnRow?.run_id) await deps.queue.cancel(turnRow.run_id);
        appendEvent(deps.fdb, {
          stream: `attempt:${jobId}#${p.attempt}`,
          idempotencyKey: `turn-stop-fin:${step.turnId}`,
          type: "turn.finished",
          actor: "factory",
          payload: {
            turnId: step.turnId,
            jobId,
            attempt: p.attempt,
            outcome: "stopped",
            sessionId: null,
            assessment: null,
            error: "Stopped by operator or source",
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: null,
          },
        });
        break;
      }
      case "mark_stopped": {
        appendEvent(deps.fdb, {
          stream: `job:${jobId}`,
          idempotencyKey: `stopped:${jobId}:${p.attempt}`,
          type: "job.stopped",
          actor: "factory",
          payload: { reason: "Stopped" },
        });
        transitionStage(deps, jobId, p.stage, "failed", "stopped", `stage-stop:${jobId}:${p.attempt}`, "Stopped");
        break;
      }
      case "open_retry_attempt": {
        const nextAttempt = p.attempt + 1;
        appendEvent(deps.fdb, {
          stream: `attempt:${jobId}#${nextAttempt}`,
          idempotencyKey: `attempt-open:${jobId}:${nextAttempt}`,
          type: "attempt.opened",
          actor: "factory",
          payload: { jobId, attempt: nextAttempt, branch: branchNameOf(jobRow.key, nextAttempt), note: null },
        });
        transitionStage(deps, jobId, p.stage, "queued", "retry", `stage-retry:${jobId}:${nextAttempt}`);
        break;
      }
      case "dispatch_turn": {
        const count = (
          deps.fdb.sqlite
            .prepare("SELECT COUNT(*) AS c FROM turns WHERE job_id = ? AND attempt = ?")
            .get(jobId, p.attempt) as { c: number }
        ).c;
        const n = count + 1;
        const turnId = `turn_${jobId}_a${p.attempt}_n${n}`;
        appendEvent(deps.fdb, {
          stream: `attempt:${jobId}#${p.attempt}`,
          idempotencyKey: `turn-req:${turnId}`,
          type: "turn.requested",
          actor: "factory",
          payload: {
            turnId,
            jobId,
            attempt: p.attempt,
            n,
            kind: step.turnKind,
            harness: HarnessId.parse(jobRow.harness),
            model: jobRow.model,
            promptNote: null,
          },
        });
        const { runId } = await deps.queue.start("runTurn", { turnId }, `runTurn:${turnId}:1`);
        appendEvent(deps.fdb, {
          stream: `attempt:${jobId}#${p.attempt}`,
          idempotencyKey: `turn-disp:${turnId}:1`,
          type: "turn.dispatched",
          actor: "factory",
          payload: { turnId, runId, generation: 1 },
        });
        if (p.stage === "waiting" || p.stage === "queued") {
          const target: Stage = p.stage === "queued" ? "triage" : "implementing";
          const cause = step.turnKind === "answer" ? "answered" : step.turnKind === "ci_fix" ? "ci_failed" : step.turnKind === "conflict" ? "conflict" : step.turnKind === "review" ? "review_changes" : "agent_report";
          transitionStage(deps, jobId, p.stage, target, cause, `stage-disp:${turnId}`);
        }
        return { steps: steps + 1 };
      }
      case "revive_turn": {
        const { runId } = await deps.queue.start(
          "runTurn",
          { turnId: step.turnId },
          `runTurn:${step.turnId}:${step.generation}`,
        );
        appendEvent(deps.fdb, {
          stream: `attempt:${jobId}#${p.attempt}`,
          idempotencyKey: `turn-disp:${step.turnId}:${step.generation}`,
          type: "turn.dispatched",
          actor: "factory",
          payload: { turnId: step.turnId, runId, generation: step.generation },
        });
        return { steps: steps + 1 };
      }
      case "fail_job": {
        appendEvent(deps.fdb, {
          stream: `job:${jobId}`,
          idempotencyKey: `fail-reason:${jobId}:${p.attempt}`,
          type: "job.stopped",
          actor: "factory",
          payload: { reason: step.reason },
        });
        transitionStage(deps, jobId, p.stage, "failed", "turn_failed", `stage-fail:${jobId}:${p.attempt}`, step.reason);
        break;
      }
      case "open_pr": {
        await deps.queue.start(
          "openPr",
          { jobId, attempt: p.attempt, turnId: step.turnId },
          `openPr:${step.turnId}`,
        );
        return { steps: steps + 1 };
      }
      case "start_checks": {
        appendEvent(deps.fdb, {
          stream: `attempt:${jobId}#${p.attempt}`,
          idempotencyKey: `checks-start:${jobId}:${p.attempt}:${step.sha}`,
          type: "delivery.recorded",
          actor: "factory",
          payload: { source: "internal", deliveryId: `checks:${step.sha}`, event: "checks_started", accepted: true },
        });
        await deps.queue.start(
          "runChecks",
          { jobId, attempt: p.attempt, sha: step.sha },
          `runChecks:${jobId}:${p.attempt}:${step.sha}`,
        );
        return { steps: steps + 1 };
      }
      case "observe_pr": {
        if (deps.gitHost && p.prNumber !== null) {
          const status = await deps.gitHost.getPrStatus(jobRow.repo, p.prNumber);
          const nextCi =
            status.checks.state === "green"
              ? "green"
              : status.checks.state === "failed"
                ? "failed"
                : "pending";
          deps.fdb.sqlite
            .prepare("UPDATE jobs SET ci_state = ?, updated_at_ms = ? WHERE id = ?")
            .run(nextCi, nowMs, jobId);
          if (status.pr.state === "merged") {
            appendEvent(deps.fdb, {
              stream: `job:${jobId}`,
              idempotencyKey: `merge-ext:${jobId}:${p.prNumber}`,
              type: "merge.recorded",
              actor: "factory",
              payload: {
                attempt: p.attempt,
                prNumber: p.prNumber,
                sha: status.pr.headSha,
                headSha: status.pr.headSha,
                mainBeforeSha: null,
                via: "human",
              },
            });
            transitionStage(deps, jobId, p.stage, "merged", "merged", `stage-merge:${jobId}:${p.prNumber}`);
            break;
          }
          if (nextCi !== p.ciStatus && (nextCi === "green" || nextCi === "failed")) {
            break;
          }
        }
        scheduleJobWake(deps.fdb, jobId, nowMs + 30_000, "observe_pr");
        return { steps: steps + 1 };
      }
      case "merge_pr": {
        if (!deps.gitHost || p.prNumber === null || !p.prHeadSha) {
          return { steps };
        }
        const mainBefore = await deps.gitHost.getMainHead(jobRow.repo).catch(() => null);
        const merged = await deps.gitHost.mergePr(jobRow.repo, p.prNumber, p.prHeadSha, `${jobRow.title} (#${p.prNumber})`);
        appendEvent(deps.fdb, {
          stream: `job:${jobId}`,
          idempotencyKey: `merge:${jobId}:${p.prNumber}`,
          type: "merge.recorded",
          actor: "factory",
          payload: {
            attempt: p.attempt,
            prNumber: p.prNumber,
            sha: merged.sha,
            headSha: p.prHeadSha,
            mainBeforeSha: mainBefore,
            via: "factory",
          },
        });
        transitionStage(deps, jobId, p.stage, "merged", "merged", `stage-merge:${jobId}:${p.prNumber}`, step.reason);
        break;
      }
      case "watch_main": {
        const mergeRow = deps.fdb.sqlite
          .prepare("SELECT sha, pr_number FROM merges WHERE job_id = ? ORDER BY created_at_ms DESC LIMIT 1")
          .get(jobId) as { sha: string; pr_number: number } | undefined;
        if (deps.gitHost && mergeRow) {
          const check = await deps.gitHost.getCommitChecks(jobRow.repo, mergeRow.sha);
          if (check.state === "green") {
            appendEvent(deps.fdb, {
              stream: `job:${jobId}`,
              idempotencyKey: `revert-green:${jobId}:${mergeRow.pr_number}`,
              type: "revert.recorded",
              actor: "factory",
              payload: { prNumber: mergeRow.pr_number, revertPrNumber: null, status: "green", reason: null },
            });
            break;
          }
          if (check.state === "failed") {
            const failReason = check.failedLogTail ?? "main checks turned red";
            try {
              const rev = await deps.gitHost.revertMerge(jobRow.repo, {
                prNumber: mergeRow.pr_number,
                mergeSha: mergeRow.sha,
                reason: failReason,
              });
              appendEvent(deps.fdb, {
                stream: `job:${jobId}`,
                idempotencyKey: `revert-done:${jobId}:${mergeRow.pr_number}`,
                type: "revert.recorded",
                actor: "factory",
                payload: {
                  prNumber: mergeRow.pr_number,
                  revertPrNumber: rev.revertPrNumber,
                  status: "reverted",
                  reason: failReason,
                },
              });
              deps.fdb.sqlite
                .prepare("UPDATE merges SET watch_state = 'reverted', revert_pr_number = ?, updated_at_ms = ? WHERE job_id = ?")
                .run(rev.revertPrNumber, Date.now(), jobId);
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              appendEvent(deps.fdb, {
                stream: `job:${jobId}`,
                idempotencyKey: `revert-fail:${jobId}:${mergeRow.pr_number}`,
                type: "revert.recorded",
                actor: "factory",
                payload: {
                  prNumber: mergeRow.pr_number,
                  revertPrNumber: null,
                  status: "revert_failed",
                  reason: msg,
                },
              });
              deps.fdb.sqlite
                .prepare("UPDATE merges SET watch_state = 'revert_failed', revert_reason = ?, updated_at_ms = ? WHERE job_id = ?")
                .run(msg, Date.now(), jobId);
              deps.fdb.sqlite
                .prepare("UPDATE jobs SET revert_status = 'revert_failed', revert_reason = ?, updated_at_ms = ? WHERE id = ?")
                .run(msg, Date.now(), jobId);
              await deps.queue.start(
                "chatSync",
                { jobId, kind: "revert_failed", summary: msg },
                `chat:revert-failed:${jobId}:${mergeRow.pr_number}`,
              );
            }
            break;
          }
        }
        scheduleJobWake(deps.fdb, jobId, nowMs + 30_000, "watch_main");
        return { steps: steps + 1 };
      }
      case "revert_merge": {
        scheduleJobWake(deps.fdb, jobId, nowMs + 60_000, "revert_pending");
        return { steps: steps + 1 };
      }
      case "announce_done": {
        if (source && jobRow.pr_url) {
          await source.markDone(ticketRef, jobRow.pr_url, `done:${jobId}`);
        }
        appendEvent(deps.fdb, {
          stream: `job:${jobId}`,
          idempotencyKey: `done-announced:${jobId}`,
          type: "delivery.recorded",
          actor: "factory",
          payload: { source: jobRow.source, deliveryId: `done:${jobId}`, event: "done_announced", accepted: true },
        });
        await deps.queue.start(
          "chatSync",
          { jobId, kind: "merged", summary: `Merged PR #${jobRow.pr_number ?? ""}` },
          `chat:merged:${jobId}`,
        );
        break;
      }
      case "announce_failure": {
        const reason = jobRow.stop_reason ?? "Job failed";
        if (source) {
          await source.markFailed(ticketRef, reason, `fail:${jobId}:${p.attempt}`);
        }
        appendEvent(deps.fdb, {
          stream: `job:${jobId}`,
          idempotencyKey: `failure-announced:${jobId}:${p.attempt}`,
          type: "delivery.recorded",
          actor: "factory",
          payload: { source: jobRow.source, deliveryId: `fail:${jobId}:${p.attempt}`, event: "failure_announced", accepted: true },
        });
        await deps.queue.start(
          "chatSync",
          { jobId, kind: "failed", summary: reason },
          `chat:failed:${jobId}:${p.attempt}`,
        );
        break;
      }
      case "suspend_sandbox": {
        await deps.sandboxes.suspend(step.sandboxId);
        appendEvent(deps.fdb, {
          stream: `attempt:${jobId}#${p.attempt}`,
          idempotencyKey: `sb-suspend:${step.sandboxId}:${nowMs}`,
          type: "sandbox.state_changed",
          actor: "factory",
          payload: { jobId, attempt: p.attempt, sandboxId: step.sandboxId, state: "suspended" },
        });
        break;
      }
      case "terminate_sandbox": {
        await deps.sandboxes.terminate(step.sandboxId);
        appendEvent(deps.fdb, {
          stream: `attempt:${jobId}#${p.attempt}`,
          idempotencyKey: `sb-term:${step.sandboxId}`,
          type: "sandbox.state_changed",
          actor: "factory",
          payload: { jobId, attempt: p.attempt, sandboxId: step.sandboxId, state: "terminated" },
        });
        break;
      }
    }
  }

  scheduleJobWake(deps.fdb, jobId, Date.now(), "budget");
  return { steps };
}

export async function handleRunTurn(deps: WorkerDeps, ctx: TaskContext, rawArgs: unknown): Promise<{ outcome: string }> {
  const { turnId } = rawArgs as { turnId: string };
  const turn = deps.fdb.sqlite.prepare("SELECT * FROM turns WHERE id = ?").get(turnId) as
    | {
        id: string;
        job_id: string;
        attempt: number;
        kind: TurnKind;
        harness: string;
        model: string | null;
        prompt_note: string | null;
      }
    | undefined;
  if (!turn) throw new Error(`turn ${turnId} not found`);

  const job = deps.fdb.sqlite.prepare("SELECT * FROM jobs WHERE id = ?").get(turn.job_id) as {
    id: string;
    key: string;
    repo: string;
    title: string;
    description: string;
    branch: string;
    stage: string;
    source: string;
    external_id: string;
    source_url: string | null;
  };
  const attempt = deps.fdb.sqlite
    .prepare("SELECT sandbox_id, snapshot_id FROM attempts WHERE job_id = ? AND attempt = ?")
    .get(turn.job_id, turn.attempt) as { sandbox_id: string | null; snapshot_id: string | null };

  // Pre-allocate sandbox ID before creation so orphan sweeper can always track it.
  let sandboxId: SandboxId;
  if (attempt.sandbox_id) {
    sandboxId = SandboxId.parse(attempt.sandbox_id);
  } else {
    sandboxId = SandboxId.parse(`sb-${turn.job_id}-a${turn.attempt}`);
    const warm = deps.fdb.sqlite
      .prepare("SELECT image_tag FROM warm_snapshots WHERE repo = ? AND status = 'ready' ORDER BY created_at_ms DESC LIMIT 1")
      .get(job.repo) as { image_tag: string | null } | undefined;
    const snapId = warm?.image_tag ?? null;
    appendEvent(deps.fdb, {
      stream: `attempt:${turn.job_id}#${turn.attempt}`,
      idempotencyKey: `sb-alloc:${sandboxId}`,
      type: "sandbox.allocated",
      actor: "factory",
      payload: { jobId: turn.job_id, attempt: turn.attempt, sandboxId, snapshotId: snapId },
    });
  }

  const existingSb = await deps.sandboxes.get(sandboxId);
  if (!existingSb || existingSb.status === "terminated") {
    const source = attempt.snapshot_id
      ? { kind: "snapshot" as const, snapshotId: SnapshotId.parse(attempt.snapshot_id) }
      : { kind: "base-image" as const, image: deps.baseImageRef };
    await deps.sandboxes.create({
      id: sandboxId,
      name: `${job.key}-a${turn.attempt}`,
      role: "job",
      source,
    });
  } else if (existingSb.status === "suspended") {
    await deps.sandboxes.resume(sandboxId);
  }

  appendEvent(deps.fdb, {
    stream: `attempt:${turn.job_id}#${turn.attempt}`,
    idempotencyKey: `sb-run:${sandboxId}:${turnId}`,
    type: "sandbox.state_changed",
    actor: "factory",
    payload: { jobId: turn.job_id, attempt: turn.attempt, sandboxId, state: "running" },
  });

  const host = deps.driverHostFor(sandboxId);
  await host.install();

  const lastTurnWithSession = deps.fdb.sqlite
    .prepare("SELECT session_id FROM turns WHERE job_id = ? AND attempt = ? AND session_id IS NOT NULL ORDER BY n DESC LIMIT 1")
    .get(turn.job_id, turn.attempt) as { session_id: string } | undefined;

  const afterSeq = streamHeadVersion(deps.fdb, `turn:${turnId}`);
  if (afterSeq === 0) {
    const prompt = turnPrompt(turn.kind, {
      jobKey: job.key,
      title: job.title,
      description: job.description,
      repo: job.repo,
      branch: job.branch,
      note: turn.prompt_note,
    });
    await host.putInput({
      turnId,
      jobId: job.id,
      jobKey: job.key,
      harness: HarnessId.parse(turn.harness),
      model: turn.model,
      prompt,
      sessionId: lastTurnWithSession?.session_id ?? null,
      commandOverride: deps.turnCommandOverride?.(turn.harness),
    });
  }

  await host.start(turnId);

  // Micro-batch turn log lines (up to 25 lines or 50 ms) into SQLite WAL.
  let buffer: string[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (buffer.length === 0) return;
    const batch = buffer;
    buffer = [];
    const stored = appendTurnLines(deps.fdb, turnId, batch);
    for (const ev of stored) {
      if (ev.type === "stage.reported") {
        const sp = ev.payload as { stage: Stage; summary: string };
        const curJob = deps.fdb.sqlite.prepare("SELECT stage FROM jobs WHERE id = ?").get(job.id) as { stage: string };
        transitionStage(deps, job.id, Stage.parse(curJob.stage), sp.stage, "agent_report", `stage-ev:${turnId}:${ev.version}`, sp.summary);
      }
    }
  };

  let endedOutcome = "completed";
  let endedSessionId: string | null = lastTurnWithSession?.session_id ?? null;
  let endedError: string | null = null;
  let assessment: MergeAssessment | null = null;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let costUsd: number | null = null;

  const inspectLine = (raw: string) => {
    try {
      const parsed = parseLine(raw);
      if (parsed.type === "turn.ended") {
        const p = parsed.p as { outcome: string; sessionId: string | null; error?: string };
        endedOutcome = p.outcome;
        if (p.sessionId) endedSessionId = p.sessionId;
        if (p.error) endedError = p.error;
      } else if (parsed.type === "assessment.reported") {
        assessment = parsed.p as MergeAssessment;
      } else if (parsed.type === "usage.reported") {
        const u = parsed.p as {
          inputTokens: number;
          outputTokens: number;
          cacheReadTokens: number;
          cacheWriteTokens: number;
          costUsd: number | null;
        };
        inputTokens += u.inputTokens;
        outputTokens += u.outputTokens;
        cacheReadTokens += u.cacheReadTokens;
        cacheWriteTokens += u.cacheWriteTokens;
        if (u.costUsd !== null) costUsd = (costUsd ?? 0) + u.costUsd;
      }
    } catch {
      // Malformed lines are handled by appendTurnLines validation.
    }
  };

  await host.follow(
    turnId,
    afterSeq,
    (line) => {
      inspectLine(line);
      buffer.push(line);
      if (buffer.length >= 25) flush();
      else if (!flushTimer) flushTimer = setTimeout(flush, 50);
    },
    { signal: ctx.signal, maxDurationMs: 10 * 60_000 },
  );
  flush();

  appendEvent(deps.fdb, {
    stream: `attempt:${turn.job_id}#${turn.attempt}`,
    idempotencyKey: `turn-fin:${turnId}`,
    type: "turn.finished",
    actor: "factory",
    payload: {
      turnId,
      jobId: turn.job_id,
      attempt: turn.attempt,
      outcome: endedOutcome as "completed" | "waiting" | "pr_requested" | "interrupted" | "steered" | "stopped" | "failed" | "timed_out",
      sessionId: endedSessionId,
      assessment,
      error: endedError,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      costUsd,
    },
  });

  if (endedOutcome === "waiting") {
    const qRow = deps.fdb.sqlite
      .prepare("SELECT payload_json FROM events WHERE stream = ? AND type = 'question.asked' ORDER BY seq DESC LIMIT 1")
      .get(`turn:${turnId}`) as { payload_json: string } | undefined;
    const curJob = deps.fdb.sqlite.prepare("SELECT stage FROM jobs WHERE id = ?").get(job.id) as { stage: string };
    transitionStage(deps, job.id, Stage.parse(curJob.stage), "waiting", "question_asked", `stage-wait:${turnId}`);
    if (qRow) {
      const q = JSON.parse(qRow.payload_json) as { prompt: string; options?: string[] };
      const source = deps.sources.get(job.source);
      if (source) {
        await source.postQuestion(
          { source: job.source, externalId: job.external_id, repo: job.repo, url: job.source_url },
          q.prompt,
          q.options ?? [],
          `q:${turnId}`,
        );
      }
      await deps.queue.start(
        "chatSync",
        { jobId: job.id, kind: "question", summary: q.prompt, options: q.options ?? [] },
        `chat:question:${turnId}`,
      );
    }
  } else if (endedOutcome === "failed" || endedOutcome === "timed_out") {
    const curJob = deps.fdb.sqlite.prepare("SELECT stage FROM jobs WHERE id = ?").get(job.id) as { stage: string };
    appendEvent(deps.fdb, {
      stream: `job:${job.id}`,
      idempotencyKey: `stop-turn-fail:${turnId}`,
      type: "job.stopped",
      actor: "factory",
      payload: { reason: endedError ?? `Turn ${endedOutcome}` },
    });
    transitionStage(deps, job.id, Stage.parse(curJob.stage), "failed", "turn_failed", `stage-tfail:${turnId}`);
  }

  scheduleJobWake(deps.fdb, turn.job_id, Date.now(), "turn_finished");
  await deps.queue.start("advanceJob", { jobId: turn.job_id }, `adv:${turn.job_id}:after:${turnId}`);
  return { outcome: endedOutcome };
}

export async function handleOpenPr(deps: WorkerDeps, _ctx: TaskContext, rawArgs: unknown): Promise<{ prNumber: number }> {
  const { jobId, attempt, turnId } = rawArgs as { jobId: string; attempt: number; turnId: string };
  if (!deps.gitHost) throw new Error("GitHub App is not configured");

  const job = deps.fdb.sqlite.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) as {
    repo: string;
    branch: string;
    stage: string;
    title: string;
  };
  const attemptRow = deps.fdb.sqlite
    .prepare("SELECT sandbox_id FROM attempts WHERE job_id = ? AND attempt = ?")
    .get(jobId, attempt) as { sandbox_id: string | null };
  if (!attemptRow?.sandbox_id) throw new Error(`no sandbox allocated for ${jobId}#${attempt}`);

  const sandboxId = SandboxId.parse(attemptRow.sandbox_id);
  const host = deps.driverHostFor(sandboxId);
  const prReqRow = deps.fdb.sqlite
    .prepare("SELECT payload_json, created_at_ms FROM events WHERE stream = ? AND type = 'pr.requested' ORDER BY seq DESC LIMIT 1")
    .get(`turn:${turnId}`) as { payload_json: string; created_at_ms: number } | undefined;
  const prReq = prReqRow
    ? (JSON.parse(prReqRow.payload_json) as {
        title: string;
        body: string;
        screenshots?: Array<{ name: string; caption: string }>;
      })
    : { title: job.title, body: "Automated pull request.", screenshots: [] };

  const bundle = await host.changes("HEAD");
  for (const ch of bundle.changes) {
    if (isGithubWorkflowPath(ch.path)) {
      throw new Error(`secret_or_policy: refused .github path "${ch.path}"`);
    }
    if (ch.contentBase64) {
      const text = Buffer.from(ch.contentBase64, "base64").toString("utf8");
      const hits = scanSecrets(text);
      if (hits.length > 0) {
        throw new Error(`secret_in_changes: ${hits.join(", ")} in ${ch.path}`);
      }
    }
  }

  const sanitized = sanitizePrText(prReq.title, prReq.body);
  const textHits = scanSecrets(`${sanitized.title}\n${sanitized.body}`);
  if (textHits.length > 0) {
    throw new Error(`secret_in_changes: ${textHits.join(", ")} in PR text`);
  }

  // Optional screenshot evidence gate.
  let evidence:
    | {
        stored: Array<{
          name: string;
          blobSha: string;
          sha256: string;
          sizeBytes: number;
          width: number;
          height: number;
          caption: string;
          commitSha: string;
          ref: string;
        }>;
        rejected: Array<{ name: string; reason: string }>;
      }
    | undefined;
  if (prReq.screenshots && prReq.screenshots.length > 0) {
    const readouts = await host.screenshots(turnId, prReq.screenshots);
    const kept: EvidenceUploadFile[] = [];
    const rejected: Array<{ name: string; reason: string }> = [];
    for (const r of readouts ?? []) {
      if (!r.dataBase64) {
        rejected.push({ name: r.name, reason: r.error ?? "unreadable" });
        continue;
      }
      try {
        const clean = reencodePng(Buffer.from(r.dataBase64, "base64"));
        const captionHits = scanSecrets(r.caption);
        if (captionHits.length > 0) {
          rejected.push({ name: r.name, reason: "secret_in_caption" });
          continue;
        }
        kept.push({
          name: r.name,
          bytes: clean.bytes,
          sha256: clean.sha256,
          width: clean.width,
          height: clean.height,
          caption: r.caption.replace(/[\r\n]+/g, " ").trim(),
        });
      } catch {
        rejected.push({ name: r.name, reason: "invalid_png" });
      }
    }
    const stored: NonNullable<typeof evidence>["stored"] = [];
    if (kept.length > 0) {
      const tsIso = new Date(prReqRow?.created_at_ms ?? Date.now()).toISOString();
      const uploaded = await deps.gitHost.createEvidenceRef(job.repo, turnId, kept, tsIso);
      for (const f of uploaded.files) {
        stored.push({ ...f, commitSha: uploaded.commitSha, ref: uploaded.ref });
      }
    }
    evidence = { stored, rejected };
  }

  const baseSha = await deps.gitHost.getMainHead(job.repo);
  const pushed = await deps.gitHost.pushChanges({
    repo: job.repo,
    branch: job.branch,
    baseSha,
    message: sanitized.title,
    changes: bundle.changes,
  });

  appendEvent(deps.fdb, {
    stream: `attempt:${jobId}#${attempt}`,
    idempotencyKey: `pr-pushing:${turnId}`,
    type: "pr.pushing",
    actor: "factory",
    payload: { jobId, attempt, turnId, headSha: pushed.headSha, branch: job.branch },
  });

  const pr = await deps.gitHost.openOrUpdatePr({
    repo: job.repo,
    branch: job.branch,
    baseBranch: "main",
    title: sanitized.title,
    body: sanitized.body,
  });

  appendEvent(deps.fdb, {
    stream: `attempt:${jobId}#${attempt}`,
    idempotencyKey: `pr-opened:${turnId}`,
    type: "pr.opened",
    actor: "factory",
    payload: {
      jobId,
      attempt,
      turnId,
      number: pr.number,
      url: pr.url,
      headSha: pr.headSha,
      branch: job.branch,
      ...(evidence ? { evidence } : {}),
    },
  });

  transitionStage(deps, jobId, Stage.parse(job.stage), "pr", "pr_opened", `stage-pr:${turnId}`);
  scheduleJobWake(deps.fdb, jobId, Date.now(), "pr_opened");
  await deps.queue.start("advanceJob", { jobId }, `adv:${jobId}:pr:${pr.number}:${crypto.randomUUID().slice(0, 6)}`);
  return { prNumber: pr.number };
}

export async function handleRunChecks(deps: WorkerDeps, _ctx: TaskContext, rawArgs: unknown): Promise<{ status: string }> {
  const { jobId, attempt, sha } = rawArgs as { jobId: string; attempt: number; sha: string };
  const job = deps.fdb.sqlite.prepare("SELECT repo FROM jobs WHERE id = ?").get(jobId) as { repo: string };
  const recipeRow = deps.fdb.sqlite
    .prepare("SELECT raw_json FROM recipes WHERE repo = ? ORDER BY created_at_ms DESC LIMIT 1")
    .get(job.repo) as { raw_json: string } | undefined;
  const checks: string[] = recipeRow
    ? ((JSON.parse(recipeRow.raw_json) as { checks?: string[] }).checks ?? [])
    : [];

  let passed = 0;
  const summaryParts: string[] = [];
  if (checks.length > 0) {
    const attemptRow = deps.fdb.sqlite
      .prepare("SELECT sandbox_id FROM attempts WHERE job_id = ? AND attempt = ?")
      .get(jobId, attempt) as { sandbox_id: string | null };
    if (attemptRow?.sandbox_id) {
      const sbId = SandboxId.parse(attemptRow.sandbox_id);
      const info = await deps.sandboxes.get(sbId);
      if (info?.status === "suspended") await deps.sandboxes.resume(sbId);
      const host = deps.driverHostFor(sbId);
      for (const cmd of checks) {
        const res = await host.execCommand(cmd, 120_000);
        if (res.exitCode === 0) {
          passed++;
          summaryParts.push(`PASS: ${cmd}`);
        } else {
          summaryParts.push(`FAIL (${res.exitCode}): ${cmd}\n${res.output.slice(-1000)}`);
        }
      }
    }
  }
  const status = checks.length === 0 || passed === checks.length ? "passed" : "failed";
  appendEvent(deps.fdb, {
    stream: `attempt:${jobId}#${attempt}`,
    idempotencyKey: `checks-fin:${jobId}:${attempt}:${sha}`,
    type: "checks.finished",
    actor: "factory",
    payload: {
      jobId,
      attempt,
      sha,
      passed,
      total: checks.length,
      status,
      summary: summaryParts.join("\n").slice(0, 16_000) || "No recipe checks configured.",
    },
  });
  scheduleJobWake(deps.fdb, jobId, Date.now(), "checks_finished");
  await deps.queue.start("advanceJob", { jobId }, `adv:${jobId}:chk:${sha}`);
  return { status };
}

export async function handleRunCommand(deps: WorkerDeps, _ctx: TaskContext, rawArgs: unknown): Promise<{ status: string }> {
  const { jobId, attempt, commandId, command } = rawArgs as {
    jobId: string;
    attempt: number;
    commandId: string;
    command: string;
  };
  const attemptRow = deps.fdb.sqlite
    .prepare("SELECT sandbox_id FROM attempts WHERE job_id = ? AND attempt = ?")
    .get(jobId, attempt) as { sandbox_id: string | null } | undefined;
  if (!attemptRow?.sandbox_id) {
    appendEvent(deps.fdb, {
      stream: `command:${jobId}#${attempt}:${commandId}`,
      idempotencyKey: `cmd-fin:${commandId}`,
      type: "command.finished",
      actor: "factory",
      payload: { jobId, attempt, commandId, exitCode: null, output: "No sandbox available.", status: "lost" },
    });
    return { status: "lost" };
  }
  const sbId = SandboxId.parse(attemptRow.sandbox_id);
  const info = await deps.sandboxes.get(sbId);
  if (info?.status === "suspended") await deps.sandboxes.resume(sbId);
  const host = deps.driverHostFor(sbId);
  const res = await host.execCommand(command, 120_000);
  const status = res.timedOut ? "timed_out" : res.exitCode === 0 ? "succeeded" : "failed";
  appendEvent(deps.fdb, {
    stream: `command:${jobId}#${attempt}:${commandId}`,
    idempotencyKey: `cmd-fin:${commandId}`,
    type: "command.finished",
    actor: "factory",
    payload: { jobId, attempt, commandId, exitCode: res.exitCode, output: res.output, status },
  });
  return { status };
}
