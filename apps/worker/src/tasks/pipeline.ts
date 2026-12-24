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
  streamHeadVersion,
} from "@factory/db";
import { parseLine } from "@factory/events";
import {
  isGithubWorkflowPath,
  reencodePng,
  sanitizePrText,
  scanSecrets,
  type EvidenceUploadFile,
} from "@factory/git-host";
import type {
  EvaluateJobStepInput,
  EvaluateJobStepResult,
  ExecuteJobStepInput,
  ExecuteJobStepResult,
  TaskContext,
} from "@factory/workflows";
import type { WorkerDeps } from "../services.js";

export async function loadJobProgress(deps: WorkerDeps, jobId: string): Promise<JobProgress | null> {
  const job = await deps.fdb.queryOne<{
    id: string;
    key: string;
    stage: string;
    active_attempt: number | string;
    driver: string | null;
    stop_reason: string | null;
    stage_cause: string | null;
    pr_number: number | string | null;
    pr_head_sha: string | null;
    ci_state: string;
    revert_status: string | null;
    commands_unpushed: number | string;
    finished_at_ms: number | string | null;
    repo: string;
  }>("SELECT * FROM jobs WHERE id = $1", [jobId]);
  if (!job) return null;

  const activeAttempt = Number(job.active_attempt);

  const attempt = await deps.fdb.queryOne<{
    sandbox_id: string | null;
    sandbox_state: string;
    pr_number: number | string | null;
    head_sha: string | null;
    checks_status: string | null;
  }>("SELECT * FROM attempts WHERE job_id = $1 AND attempt = $2", [jobId, activeAttempt]);

  const latestTurn = await deps.fdb.queryOne<{
    id: string;
    kind: string;
    status: string;
    run_id: string | null;
    generation: number | string;
    assessment_json: string | null;
  }>("SELECT * FROM turns WHERE job_id = $1 AND attempt = $2 ORDER BY n DESC LIMIT 1", [
    jobId,
    activeAttempt,
  ]);

  let runStatus: "pending" | "running" | "succeeded" | "failed" | "canceled" | "missing" = "missing";
  if (latestTurn?.run_id) {
    runStatus = await deps.workflows.getRunStatus(latestTurn.run_id);
  }

  const prRequestedRow = await deps.fdb.queryOne<{ stream: string }>(
    `SELECT stream FROM events
     WHERE type = 'pr.requested'
       AND stream IN (SELECT 'turn:' || id FROM turns WHERE job_id = $1 AND attempt = $2)
     ORDER BY seq DESC LIMIT 1`,
    [jobId, activeAttempt],
  );
  const prRequestedForTurn = prRequestedRow
    ? TurnId.parse(prRequestedRow.stream.replace(/^turn:/, ""))
    : null;

  const prOpenedRow = await deps.fdb.queryOne<{ payload_json: string }>(
    "SELECT payload_json FROM events WHERE type = 'pr.opened' AND stream = $1 ORDER BY seq DESC LIMIT 1",
    [`attempt:${jobId}#${activeAttempt}`],
  );
  const prOpenedForTurn = prOpenedRow
    ? TurnId.parse((JSON.parse(prOpenedRow.payload_json) as { turnId: string }).turnId)
    : null;

  const repoRow = await deps.fdb.queryOne<{ autonomy: string; require_review: boolean }>(
    "SELECT autonomy, require_review FROM repos WHERE full_name = $1",
    [job.repo],
  );
  const autonomy = (repoRow?.autonomy ?? "merge_when_confident") as AutonomyMode;

  const hasEvent = async (key: string): Promise<boolean> =>
    (await deps.fdb.queryOne("SELECT 1 FROM events WHERE idempotency_key = $1", [key])) !== undefined;

  const pendingAnswer =
    job.stage === "waiting" &&
    (await deps.fdb.queryOne(
      "SELECT seq FROM events WHERE stream = $1 AND type = 'answer.submitted' ORDER BY seq DESC LIMIT 1",
      [`job:${jobId}`],
    )) !== undefined &&
    (await deps.fdb.queryOne(
      `SELECT 1 FROM turns
       WHERE job_id = $1 AND attempt = $2 AND kind = 'answer'
         AND started_at_ms >= (SELECT COALESCE(MAX(created_at_ms), 0) FROM events WHERE stream = $3 AND type = 'answer.submitted')`,
      [jobId, activeAttempt, `job:${jobId}`],
    )) === undefined;

  const pendingSteer =
    (await deps.fdb.queryOne(
      "SELECT seq FROM events WHERE stream = $1 AND type = 'steer.requested' ORDER BY seq DESC LIMIT 1",
      [`job:${jobId}`],
    )) !== undefined &&
    (await deps.fdb.queryOne(
      `SELECT 1 FROM turns
       WHERE job_id = $1 AND attempt = $2 AND kind = 'steer'
         AND started_at_ms >= (SELECT COALESCE(MAX(created_at_ms), 0) FROM events WHERE stream = $3 AND type = 'steer.requested')`,
      [jobId, activeAttempt, `job:${jobId}`],
    )) === undefined;

  const handbackRow = await deps.fdb.queryOne<{
    payload_json: string;
    created_at_ms: number | string;
  }>(
    "SELECT payload_json, created_at_ms FROM events WHERE stream = $1 AND type = 'job.handed_back' ORDER BY seq DESC LIMIT 1",
    [`job:${jobId}`],
  );
  const pendingHandbackTurn =
    Boolean(handbackRow && (JSON.parse(handbackRow.payload_json) as { startsTurn?: boolean }).startsTurn) &&
    (await deps.fdb.queryOne(
      "SELECT 1 FROM turns WHERE job_id = $1 AND attempt = $2 AND kind = 'handback' AND started_at_ms >= $3",
      [jobId, activeAttempt, Number(handbackRow?.created_at_ms ?? 0)],
    )) === undefined;

  const assessment: MergeAssessment | null = latestTurn?.assessment_json
    ? (JSON.parse(latestTurn.assessment_json) as MergeAssessment)
    : null;

  const stage = Stage.parse(job.stage);
  const prHeadSha = attempt?.head_sha ?? job.pr_head_sha;
  const prNumberRaw = attempt?.pr_number ?? job.pr_number;
  const prNumber = prNumberRaw === null || prNumberRaw === undefined ? null : Number(prNumberRaw);
  const ciStatus =
    job.ci_state === "green" || job.ci_state === "failed" || job.ci_state === "pending"
      ? job.ci_state
      : "unknown";

  const ciFixRow = await deps.fdb.queryOne<{ c: string | number }>(
    "SELECT COUNT(*) AS c FROM turns WHERE job_id = $1 AND attempt = $2 AND kind = 'ci_fix'",
    [jobId, activeAttempt],
  );

  return {
    jobId: JobId.parse(job.id),
    stage,
    attempt: activeAttempt,
    stopRequested: await hasEvent(`stop-req:${jobId}:${activeAttempt}`),
    takenOver: job.driver !== null,
    activeTurn: latestTurn
      ? {
          id: TurnId.parse(latestTurn.id),
          kind: latestTurn.kind as TurnKind,
          status: latestTurn.status as "pending" | "running" | "finished",
          runStatus,
          revivals: Number(latestTurn.generation),
        }
      : null,
    pendingAnswer,
    pendingSteer,
    pendingHandbackTurn,
    retryRequested: await hasEvent(`retry-req:${jobId}:${activeAttempt + 1}`),
    prRequestedForTurn,
    prOpenedForTurn,
    prNumber,
    prHeadSha,
    prState: stage === "merged" ? "merged" : prNumber ? "open" : "none",
    checksStartedForSha:
      prHeadSha && (await hasEvent(`checks-start:${jobId}:${activeAttempt}:${prHeadSha}`))
        ? prHeadSha
        : null,
    checksFinishedForSha: prHeadSha && attempt?.checks_status ? prHeadSha : null,
    ciStatus,
    hasConflict: false,
    reviewRequestedChanges: false,
    ciFixAttempts: Number(ciFixRow?.c ?? 0),
    maxCiFixAttempts: 3,
    autonomy,
    assessment,
    mergeChecks: {
      prOpen: prNumber !== null && stage !== "merged",
      headShaMatches: Boolean(prHeadSha),
      githubChecksGreen: ciStatus === "green",
      recipeChecksPassed: attempt?.checks_status === "passed" || attempt?.checks_status === null,
      mergeableClean: true,
      requiredReviewMet: !Boolean(repoRow?.require_review),
      takenOver: job.driver !== null,
      unpushedCommands: Number(job.commands_unpushed ?? 0),
    },
    sandboxId: attempt?.sandbox_id ? SandboxId.parse(attempt.sandbox_id) : null,
    sandboxState: (attempt?.sandbox_state ?? "none") as JobProgress["sandboxState"],
    failedAtMs: stage === "failed" && job.finished_at_ms !== null ? Number(job.finished_at_ms) : null,
    postMergeWatch: (job.revert_status as JobProgress["postMergeWatch"]) ?? "none",
    claimAnnounced: await hasEvent(`claim-announced:${jobId}`),
    doneAnnounced: await hasEvent(`done-announced:${jobId}`),
    failureAnnounced: await hasEvent(`failure-announced:${jobId}:${activeAttempt}`),
  };
}

async function transitionStage(
  deps: WorkerDeps,
  jobId: string,
  from: Stage,
  to: Stage,
  cause: Parameters<typeof decideStage>[2],
  idempotencyKey: string,
  summary?: string,
): Promise<void> {
  const decision = decideStage(from, to, cause);
  if (decision.kind !== "apply") return;
  await appendEvent(deps.fdb, {
    stream: `job:${jobId}`,
    idempotencyKey,
    type: "job.stage_changed",
    actor: "factory",
    payload: { from, to, cause, ...(summary ? { summary } : {}) },
  });
}

export async function handleEvaluateJobStep(
  deps: WorkerDeps,
  _ctx: TaskContext,
  input: EvaluateJobStepInput,
): Promise<EvaluateJobStepResult> {
  const p = await loadJobProgress(deps, input.jobId);
  if (!p) {
    return {
      missing: true,
      step: { kind: "wait", reason: "missing", wakeAfterMs: 0 },
      attempt: 0,
      stage: "failed",
      sandboxId: null,
      sandboxState: "none",
    };
  }
  const step = nextJobStep(p, input.nowMs);
  return {
    missing: false,
    step,
    attempt: p.attempt,
    stage: p.stage,
    sandboxId: p.sandboxId,
    sandboxState: p.sandboxState,
  };
}

export async function handleExecuteJobStep(
  deps: WorkerDeps,
  _ctx: TaskContext,
  input: ExecuteJobStepInput,
): Promise<ExecuteJobStepResult> {
  const { jobId, step } = input;
  const nowMs = Date.now();

  if (step.kind === "record_turn_dispatched") {
    await appendEvent(deps.fdb, {
      stream: `attempt:${jobId}#${input.attempt}`,
      idempotencyKey: `turn-disp:${step.turnId}:${step.generation}`,
      type: "turn.dispatched",
      actor: "factory",
      payload: {
        turnId: step.turnId,
        runId: step.runId,
        generation: step.generation,
      },
    });
    return {};
  }

  const p = await loadJobProgress(deps, jobId);
  if (!p) return {};

  const jobRow = await deps.fdb.queryOne<{
    key: string;
    repo: string;
    source: string;
    external_id: string;
    source_url: string | null;
    title: string;
    harness: string;
    model: string | null;
    branch: string;
    pr_number: number | string | null;
    pr_url: string | null;
    pr_head_sha: string | null;
    stop_reason: string | null;
  }>("SELECT * FROM jobs WHERE id = $1", [jobId]);
  if (!jobRow) return {};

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
        await source.announceClaim(
          ticketRef,
          `${deps.publicUrl}/jobs/${encodeURIComponent(jobId)}`,
          `claim:${jobId}`,
        );
      }
      await appendEvent(deps.fdb, {
        stream: `job:${jobId}`,
        idempotencyKey: `claim-announced:${jobId}`,
        type: "delivery.recorded",
        actor: "factory",
        payload: {
          source: jobRow.source,
          deliveryId: `claim:${jobId}`,
          event: "claim_announced",
          accepted: true,
        },
      });
      await deps.workflows.triggerTask(
        "chatSync",
        { jobId, kind: "claimed", summary: "Job queued and starting sandbox." },
        { idempotencyKey: `chat:claimed:${jobId}` },
      );
      return {};
    }

    case "stop_active_turn": {
      const turnRow = await deps.fdb.queryOne<{ run_id: string | null }>(
        "SELECT run_id FROM turns WHERE id = $1",
        [step.turnId],
      );
      if (turnRow?.run_id) {
        await deps.workflows.cancelRun(turnRow.run_id);
      }
      await appendEvent(deps.fdb, {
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
      return {};
    }

    case "mark_stopped": {
      await appendEvent(deps.fdb, {
        stream: `job:${jobId}`,
        idempotencyKey: `stopped:${jobId}:${p.attempt}`,
        type: "job.stopped",
        actor: "factory",
        payload: { reason: "Stopped" },
      });
      await transitionStage(
        deps,
        jobId,
        p.stage,
        "failed",
        "stopped",
        `stage-stop:${jobId}:${p.attempt}`,
        "Stopped",
      );
      return {};
    }

    case "open_retry_attempt": {
      const nextAttempt = p.attempt + 1;
      await appendEvent(deps.fdb, {
        stream: `attempt:${jobId}#${nextAttempt}`,
        idempotencyKey: `attempt-open:${jobId}:${nextAttempt}`,
        type: "attempt.opened",
        actor: "factory",
        payload: {
          jobId,
          attempt: nextAttempt,
          branch: branchNameOf(jobRow.key, nextAttempt),
          note: null,
        },
      });
      await transitionStage(
        deps,
        jobId,
        p.stage,
        "queued",
        "retry",
        `stage-retry:${jobId}:${nextAttempt}`,
      );
      return {};
    }

    case "dispatch_turn": {
      const countRow = await deps.fdb.queryOne<{ c: string | number }>(
        "SELECT COUNT(*) AS c FROM turns WHERE job_id = $1 AND attempt = $2",
        [jobId, p.attempt],
      );
      const n = Number(countRow?.c ?? 0) + 1;
      const turnId = `turn_${jobId}_a${p.attempt}_n${n}`;
      await appendEvent(deps.fdb, {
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
      if (p.stage === "waiting" || p.stage === "queued") {
        const target: Stage = p.stage === "queued" ? "triage" : "implementing";
        const cause =
          step.turnKind === "answer"
            ? "answered"
            : step.turnKind === "ci_fix"
              ? "ci_failed"
              : step.turnKind === "conflict"
                ? "conflict"
                : step.turnKind === "review"
                  ? "review_changes"
                  : "agent_report";
        await transitionStage(deps, jobId, p.stage, target, cause, `stage-disp:${turnId}`);
      }
      return { turnId, generation: 1 };
    }

    case "revive_turn": {
      return { turnId: step.turnId, generation: step.generation };
    }

    case "fail_job": {
      await appendEvent(deps.fdb, {
        stream: `job:${jobId}`,
        idempotencyKey: `fail-reason:${jobId}:${p.attempt}`,
        type: "job.stopped",
        actor: "factory",
        payload: { reason: step.reason },
      });
      await transitionStage(
        deps,
        jobId,
        p.stage,
        "failed",
        "turn_failed",
        `stage-fail:${jobId}:${p.attempt}`,
        step.reason,
      );
      return {};
    }

    case "start_checks": {
      await appendEvent(deps.fdb, {
        stream: `attempt:${jobId}#${p.attempt}`,
        idempotencyKey: `checks-start:${jobId}:${p.attempt}:${step.sha}`,
        type: "delivery.recorded",
        actor: "factory",
        payload: {
          source: "internal",
          deliveryId: `checks:${step.sha}`,
          event: "checks_started",
          accepted: true,
        },
      });
      return {};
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
        await deps.fdb.query("UPDATE jobs SET ci_state = $1, updated_at_ms = $2 WHERE id = $3", [
          nextCi,
          nowMs,
          jobId,
        ]);
        if (status.pr.state === "merged") {
          await appendEvent(deps.fdb, {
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
          await transitionStage(
            deps,
            jobId,
            p.stage,
            "merged",
            "merged",
            `stage-merge:${jobId}:${p.prNumber}`,
          );
          return {};
        }
        if (nextCi !== p.ciStatus && (nextCi === "green" || nextCi === "failed")) {
          return {};
        }
      }
      return { wakeAfterMs: 30_000 };
    }

    case "merge_pr": {
      if (!deps.gitHost || p.prNumber === null || !p.prHeadSha) {
        return {};
      }
      const mainBefore = await deps.gitHost.getMainHead(jobRow.repo).catch(() => null);
      const merged = await deps.gitHost.mergePr(
        jobRow.repo,
        p.prNumber,
        p.prHeadSha,
        `${jobRow.title} (#${p.prNumber})`,
      );
      await appendEvent(deps.fdb, {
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
      await transitionStage(
        deps,
        jobId,
        p.stage,
        "merged",
        "merged",
        `stage-merge:${jobId}:${p.prNumber}`,
        step.reason,
      );
      return {};
    }

    case "watch_main": {
      const mergeRow = await deps.fdb.queryOne<{ sha: string; pr_number: number | string }>(
        "SELECT sha, pr_number FROM merges WHERE job_id = $1 ORDER BY created_at_ms DESC LIMIT 1",
        [jobId],
      );
      if (deps.gitHost && mergeRow) {
        const prNumber = Number(mergeRow.pr_number);
        const check = await deps.gitHost.getCommitChecks(jobRow.repo, mergeRow.sha);
        if (check.state === "green") {
          await appendEvent(deps.fdb, {
            stream: `job:${jobId}`,
            idempotencyKey: `revert-green:${jobId}:${prNumber}`,
            type: "revert.recorded",
            actor: "factory",
            payload: { prNumber, revertPrNumber: null, status: "green", reason: null },
          });
          return {};
        }
        if (check.state === "failed") {
          const failReason = check.failedLogTail ?? "main checks turned red";
          try {
            const rev = await deps.gitHost.revertMerge(jobRow.repo, {
              prNumber,
              mergeSha: mergeRow.sha,
              reason: failReason,
            });
            await appendEvent(deps.fdb, {
              stream: `job:${jobId}`,
              idempotencyKey: `revert-done:${jobId}:${prNumber}`,
              type: "revert.recorded",
              actor: "factory",
              payload: {
                prNumber,
                revertPrNumber: rev.revertPrNumber,
                status: "reverted",
                reason: failReason,
              },
            });
            await deps.fdb.query(
              "UPDATE merges SET watch_state = 'reverted', revert_pr_number = $1, updated_at_ms = $2 WHERE job_id = $3",
              [rev.revertPrNumber, Date.now(), jobId],
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await appendEvent(deps.fdb, {
              stream: `job:${jobId}`,
              idempotencyKey: `revert-fail:${jobId}:${prNumber}`,
              type: "revert.recorded",
              actor: "factory",
              payload: {
                prNumber,
                revertPrNumber: null,
                status: "revert_failed",
                reason: msg,
              },
            });
            await deps.fdb.query(
              "UPDATE merges SET watch_state = 'revert_failed', revert_reason = $1, updated_at_ms = $2 WHERE job_id = $3",
              [msg, Date.now(), jobId],
            );
            await deps.fdb.query(
              "UPDATE jobs SET revert_status = 'revert_failed', revert_reason = $1, updated_at_ms = $2 WHERE id = $3",
              [msg, Date.now(), jobId],
            );
            await deps.workflows.triggerTask(
              "chatSync",
              { jobId, kind: "revert_failed", summary: msg },
              { idempotencyKey: `chat:revert-failed:${jobId}:${prNumber}` },
            );
          }
          return {};
        }
      }
      return { wakeAfterMs: 30_000 };
    }

    case "revert_merge": {
      return { wakeAfterMs: 60_000 };
    }

    case "announce_done": {
      if (source && jobRow.pr_url) {
        await source.markDone(ticketRef, jobRow.pr_url, `done:${jobId}`);
      }
      await appendEvent(deps.fdb, {
        stream: `job:${jobId}`,
        idempotencyKey: `done-announced:${jobId}`,
        type: "delivery.recorded",
        actor: "factory",
        payload: {
          source: jobRow.source,
          deliveryId: `done:${jobId}`,
          event: "done_announced",
          accepted: true,
        },
      });
      await deps.workflows.triggerTask(
        "chatSync",
        { jobId, kind: "merged", summary: `Merged PR #${jobRow.pr_number ?? ""}` },
        { idempotencyKey: `chat:merged:${jobId}` },
      );
      return {};
    }

    case "announce_failure": {
      const reason = jobRow.stop_reason ?? "Job failed";
      if (source) {
        await source.markFailed(ticketRef, reason, `fail:${jobId}:${p.attempt}`);
      }
      await appendEvent(deps.fdb, {
        stream: `job:${jobId}`,
        idempotencyKey: `failure-announced:${jobId}:${p.attempt}`,
        type: "delivery.recorded",
        actor: "factory",
        payload: {
          source: jobRow.source,
          deliveryId: `fail:${jobId}:${p.attempt}`,
          event: "failure_announced",
          accepted: true,
        },
      });
      await deps.workflows.triggerTask(
        "chatSync",
        { jobId, kind: "failed", summary: reason },
        { idempotencyKey: `chat:failed:${jobId}:${p.attempt}` },
      );
      return {};
    }

    case "suspend_sandbox": {
      await deps.sandboxes.suspend(step.sandboxId);
      await appendEvent(deps.fdb, {
        stream: `attempt:${jobId}#${p.attempt}`,
        idempotencyKey: `sb-suspend:${step.sandboxId}:${nowMs}`,
        type: "sandbox.state_changed",
        actor: "factory",
        payload: { jobId, attempt: p.attempt, sandboxId: step.sandboxId, state: "suspended" },
      });
      return {};
    }

    case "terminate_sandbox": {
      await deps.sandboxes.terminate(step.sandboxId);
      await appendEvent(deps.fdb, {
        stream: `attempt:${jobId}#${p.attempt}`,
        idempotencyKey: `sb-term:${step.sandboxId}`,
        type: "sandbox.state_changed",
        actor: "factory",
        payload: { jobId, attempt: p.attempt, sandboxId: step.sandboxId, state: "terminated" },
      });
      return {};
    }

    case "open_pr":
    case "wait":
      return {};
  }
}

export async function handleRunTurn(
  deps: WorkerDeps,
  ctx: TaskContext,
  rawArgs: unknown,
): Promise<{ outcome: string }> {
  const { turnId } = rawArgs as { turnId: string };
  const turn = await deps.fdb.queryOne<{
    id: string;
    job_id: string;
    attempt: number | string;
    kind: TurnKind;
    harness: string;
    model: string | null;
    prompt_note: string | null;
  }>("SELECT * FROM turns WHERE id = $1", [turnId]);
  if (!turn) throw new Error(`turn ${turnId} not found`);

  const turnAttempt = Number(turn.attempt);
  const job = await deps.fdb.queryOne<{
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
  }>("SELECT * FROM jobs WHERE id = $1", [turn.job_id]);
  if (!job) throw new Error(`job ${turn.job_id} not found`);

  const attempt = await deps.fdb.queryOne<{ sandbox_id: string | null; snapshot_id: string | null }>(
    "SELECT sandbox_id, snapshot_id FROM attempts WHERE job_id = $1 AND attempt = $2",
    [turn.job_id, turnAttempt],
  );
  if (!attempt) throw new Error(`attempt ${turn.job_id}#${turnAttempt} not found`);

  // Pre-allocate sandbox ID before creation so orphan sweeper can always track it.
  let sandboxId: SandboxId;
  if (attempt.sandbox_id) {
    sandboxId = SandboxId.parse(attempt.sandbox_id);
  } else {
    sandboxId = SandboxId.parse(`sb-${turn.job_id}-a${turnAttempt}`);
    const warm = await deps.fdb.queryOne<{ image_tag: string | null }>(
      "SELECT image_tag FROM warm_snapshots WHERE repo = $1 AND status = 'ready' ORDER BY created_at_ms DESC LIMIT 1",
      [job.repo],
    );
    const snapId = warm?.image_tag ?? null;
    await appendEvent(deps.fdb, {
      stream: `attempt:${turn.job_id}#${turnAttempt}`,
      idempotencyKey: `sb-alloc:${sandboxId}`,
      type: "sandbox.allocated",
      actor: "factory",
      payload: { jobId: turn.job_id, attempt: turnAttempt, sandboxId, snapshotId: snapId },
    });
  }

  const existingSb = await deps.sandboxes.get(sandboxId);
  if (!existingSb || existingSb.status === "terminated") {
    const source = attempt.snapshot_id
      ? { kind: "snapshot" as const, snapshotId: SnapshotId.parse(attempt.snapshot_id) }
      : { kind: "base-image" as const, image: deps.baseImageRef };
    await deps.sandboxes.create({
      id: sandboxId,
      name: `${job.key}-a${turnAttempt}`,
      role: "job",
      source,
    });
  } else if (existingSb.status === "suspended") {
    await deps.sandboxes.resume(sandboxId);
  }

  await appendEvent(deps.fdb, {
    stream: `attempt:${turn.job_id}#${turnAttempt}`,
    idempotencyKey: `sb-run:${sandboxId}:${turnId}`,
    type: "sandbox.state_changed",
    actor: "factory",
    payload: { jobId: turn.job_id, attempt: turnAttempt, sandboxId, state: "running" },
  });

  const host = deps.driverHostFor(sandboxId);
  await host.install();

  const lastTurnWithSession = await deps.fdb.queryOne<{ session_id: string }>(
    "SELECT session_id FROM turns WHERE job_id = $1 AND attempt = $2 AND session_id IS NOT NULL ORDER BY n DESC LIMIT 1",
    [turn.job_id, turnAttempt],
  );

  const afterSeq = await streamHeadVersion(deps.fdb, `turn:${turnId}`);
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

  // Micro-batch turn log lines (up to 25 lines or 50 ms) into PostgreSQL sequentially.
  let buffer: string[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let flushChain: Promise<void> = Promise.resolve();

  const scheduleFlush = () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (buffer.length === 0) return;
    const batch = buffer;
    buffer = [];
    flushChain = flushChain.then(async () => {
      const stored = await appendTurnLines(deps.fdb, turnId, batch);
      for (const ev of stored) {
        if (ev.type === "stage.reported") {
          const sp = ev.payload as { stage: Stage; summary: string };
          const curJob = await deps.fdb.queryOne<{ stage: string }>(
            "SELECT stage FROM jobs WHERE id = $1",
            [job.id],
          );
          if (curJob) {
            await transitionStage(
              deps,
              job.id,
              Stage.parse(curJob.stage),
              sp.stage,
              "agent_report",
              `stage-ev:${turnId}:${ev.version}`,
              sp.summary,
            );
          }
        }
      }
    });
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
      if (buffer.length >= 25) scheduleFlush();
      else if (!flushTimer) flushTimer = setTimeout(scheduleFlush, 50);
    },
    { signal: ctx.signal, maxDurationMs: 10 * 60_000 },
  );
  scheduleFlush();
  await flushChain;

  await appendEvent(deps.fdb, {
    stream: `attempt:${turn.job_id}#${turnAttempt}`,
    idempotencyKey: `turn-fin:${turnId}`,
    type: "turn.finished",
    actor: "factory",
    payload: {
      turnId,
      jobId: turn.job_id,
      attempt: turnAttempt,
      outcome: endedOutcome as
        | "completed"
        | "waiting"
        | "pr_requested"
        | "interrupted"
        | "steered"
        | "stopped"
        | "failed"
        | "timed_out",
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
    const qRow = await deps.fdb.queryOne<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE stream = $1 AND type = 'question.asked' ORDER BY seq DESC LIMIT 1",
      [`turn:${turnId}`],
    );
    const curJob = await deps.fdb.queryOne<{ stage: string }>(
      "SELECT stage FROM jobs WHERE id = $1",
      [job.id],
    );
    if (curJob) {
      await transitionStage(
        deps,
        job.id,
        Stage.parse(curJob.stage),
        "waiting",
        "question_asked",
        `stage-wait:${turnId}`,
      );
    }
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
      await deps.workflows.triggerTask(
        "chatSync",
        { jobId: job.id, kind: "question", summary: q.prompt, options: q.options ?? [] },
        { idempotencyKey: `chat:question:${turnId}` },
      );
    }
  } else if (endedOutcome === "failed" || endedOutcome === "timed_out") {
    const curJob = await deps.fdb.queryOne<{ stage: string }>(
      "SELECT stage FROM jobs WHERE id = $1",
      [job.id],
    );
    await appendEvent(deps.fdb, {
      stream: `job:${job.id}`,
      idempotencyKey: `stop-turn-fail:${turnId}`,
      type: "job.stopped",
      actor: "factory",
      payload: { reason: endedError ?? `Turn ${endedOutcome}` },
    });
    if (curJob) {
      await transitionStage(
        deps,
        job.id,
        Stage.parse(curJob.stage),
        "failed",
        "turn_failed",
        `stage-tfail:${turnId}`,
      );
    }
  }

  return { outcome: endedOutcome };
}

export async function handleOpenPr(
  deps: WorkerDeps,
  _ctx: TaskContext,
  rawArgs: unknown,
): Promise<{ prNumber: number }> {
  const { jobId, attempt, turnId } = rawArgs as { jobId: string; attempt: number; turnId: string };
  if (!deps.gitHost) throw new Error("GitHub App is not configured");

  const job = await deps.fdb.queryOne<{
    repo: string;
    branch: string;
    stage: string;
    title: string;
  }>("SELECT repo, branch, stage, title FROM jobs WHERE id = $1", [jobId]);
  if (!job) throw new Error(`job ${jobId} not found`);

  const attemptRow = await deps.fdb.queryOne<{ sandbox_id: string | null }>(
    "SELECT sandbox_id FROM attempts WHERE job_id = $1 AND attempt = $2",
    [jobId, attempt],
  );
  if (!attemptRow?.sandbox_id) throw new Error(`no sandbox allocated for ${jobId}#${attempt}`);

  const sandboxId = SandboxId.parse(attemptRow.sandbox_id);
  const host = deps.driverHostFor(sandboxId);
  const prReqRow = await deps.fdb.queryOne<{ payload_json: string; created_at_ms: number | string }>(
    "SELECT payload_json, created_at_ms FROM events WHERE stream = $1 AND type = 'pr.requested' ORDER BY seq DESC LIMIT 1",
    [`turn:${turnId}`],
  );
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
      const tsIso = new Date(Number(prReqRow?.created_at_ms ?? Date.now())).toISOString();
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

  await appendEvent(deps.fdb, {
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

  await appendEvent(deps.fdb, {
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

  await transitionStage(deps, jobId, Stage.parse(job.stage), "pr", "pr_opened", `stage-pr:${turnId}`);
  return { prNumber: pr.number };
}

export async function handleRunChecks(
  deps: WorkerDeps,
  _ctx: TaskContext,
  rawArgs: unknown,
): Promise<{ status: string }> {
  const { jobId, attempt, sha } = rawArgs as { jobId: string; attempt: number; sha: string };
  const job = await deps.fdb.queryOne<{ repo: string }>("SELECT repo FROM jobs WHERE id = $1", [
    jobId,
  ]);
  if (!job) throw new Error(`job ${jobId} not found`);

  const recipeRow = await deps.fdb.queryOne<{ raw_json: string }>(
    "SELECT raw_json FROM recipes WHERE repo = $1 ORDER BY created_at_ms DESC LIMIT 1",
    [job.repo],
  );
  const checks: string[] = recipeRow
    ? ((JSON.parse(recipeRow.raw_json) as { checks?: string[] }).checks ?? [])
    : [];

  let passed = 0;
  const summaryParts: string[] = [];
  if (checks.length > 0) {
    const attemptRow = await deps.fdb.queryOne<{ sandbox_id: string | null }>(
      "SELECT sandbox_id FROM attempts WHERE job_id = $1 AND attempt = $2",
      [jobId, attempt],
    );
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
  await appendEvent(deps.fdb, {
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
  return { status };
}

export async function handleRunCommand(
  deps: WorkerDeps,
  _ctx: TaskContext,
  rawArgs: unknown,
): Promise<{ status: string }> {
  const { jobId, attempt, commandId, command } = rawArgs as {
    jobId: string;
    attempt: number;
    commandId: string;
    command: string;
  };
  const attemptRow = await deps.fdb.queryOne<{ sandbox_id: string | null }>(
    "SELECT sandbox_id FROM attempts WHERE job_id = $1 AND attempt = $2",
    [jobId, attempt],
  );
  if (!attemptRow?.sandbox_id) {
    await appendEvent(deps.fdb, {
      stream: `command:${jobId}#${attempt}:${commandId}`,
      idempotencyKey: `cmd-fin:${commandId}`,
      type: "command.finished",
      actor: "factory",
      payload: {
        jobId,
        attempt,
        commandId,
        exitCode: null,
        output: "No sandbox available.",
        status: "lost",
      },
    });
    return { status: "lost" };
  }
  const sbId = SandboxId.parse(attemptRow.sandbox_id);
  const info = await deps.sandboxes.get(sbId);
  if (info?.status === "suspended") await deps.sandboxes.resume(sbId);
  const host = deps.driverHostFor(sbId);
  const res = await host.execCommand(command, 120_000);
  const status = res.timedOut ? "timed_out" : res.exitCode === 0 ? "succeeded" : "failed";
  await appendEvent(deps.fdb, {
    stream: `command:${jobId}#${attempt}:${commandId}`,
    idempotencyKey: `cmd-fin:${commandId}`,
    type: "command.finished",
    actor: "factory",
    payload: { jobId, attempt, commandId, exitCode: res.exitCode, output: res.output, status },
  });
  return { status };
}
