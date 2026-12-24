import type { AutonomyMode, JobId, SandboxId, Stage, TurnId } from "./ids.js";
import { decideMerge, type MergeAssessment, type MergeHardChecks } from "./merge.js";
import type { TurnKind } from "./turns.js";

export const FAILED_SANDBOX_RETENTION_MS = 3 * 24 * 60 * 60 * 1000; // 3 days

export interface JobProgress {
  jobId: JobId;
  stage: Stage;
  attempt: number;
  stopRequested: boolean;
  takenOver: boolean;
  activeTurn: {
    id: TurnId;
    kind: TurnKind;
    status: "pending" | "running" | "finished";
    runStatus: "pending" | "running" | "succeeded" | "failed" | "canceled" | "missing";
    revivals: number;
  } | null;
  pendingAnswer: boolean;
  pendingSteer: boolean;
  pendingHandbackTurn: boolean;
  retryRequested: boolean;
  prRequestedForTurn: TurnId | null;
  prOpenedForTurn: TurnId | null;
  prNumber: number | null;
  prHeadSha: string | null;
  prState: "none" | "open" | "merged" | "closed";
  checksStartedForSha: string | null;
  checksFinishedForSha: string | null;
  ciStatus: "unknown" | "pending" | "green" | "failed";
  hasConflict: boolean;
  reviewRequestedChanges: boolean;
  ciFixAttempts: number;
  maxCiFixAttempts: number;
  autonomy: AutonomyMode;
  assessment: MergeAssessment | null;
  mergeChecks: MergeHardChecks;
  sandboxId: SandboxId | null;
  sandboxState: "none" | "running" | "suspended" | "terminated";
  failedAtMs: number | null;
  postMergeWatch: "none" | "watching" | "green" | "failed" | "reverted" | "revert_failed";
  claimAnnounced: boolean;
  doneAnnounced: boolean;
  failureAnnounced: boolean;
}

export type JobStep =
  | { kind: "announce_claim" }
  | { kind: "stop_active_turn"; turnId: TurnId }
  | { kind: "mark_stopped" }
  | { kind: "open_retry_attempt" }
  | { kind: "revive_turn"; turnId: TurnId; generation: number }
  | { kind: "fail_job"; reason: string }
  | { kind: "dispatch_turn"; turnKind: TurnKind }
  | { kind: "open_pr"; turnId: TurnId }
  | { kind: "start_checks"; sha: string }
  | { kind: "observe_pr" }
  | { kind: "merge_pr"; reason: string }
  | { kind: "watch_main" }
  | { kind: "revert_merge" }
  | { kind: "announce_done" }
  | { kind: "announce_failure" }
  | { kind: "suspend_sandbox"; sandboxId: SandboxId }
  | { kind: "terminate_sandbox"; sandboxId: SandboxId }
  | { kind: "wait"; wakeAfterMs: number; reason: string };

export function nextJobStep(p: JobProgress, nowMs: number): JobStep {
  if (!p.claimAnnounced && p.stage !== "failed" && p.stage !== "merged") {
    return { kind: "announce_claim" };
  }

  if (p.stopRequested && p.stage !== "failed" && p.stage !== "merged") {
    if (p.activeTurn && p.activeTurn.status !== "finished") {
      return { kind: "stop_active_turn", turnId: p.activeTurn.id };
    }
    return { kind: "mark_stopped" };
  }

  if (p.stage === "failed") {
    if (p.retryRequested) {
      return { kind: "open_retry_attempt" };
    }
    if (!p.failureAnnounced) {
      return { kind: "announce_failure" };
    }
    if (
      p.sandboxId &&
      p.sandboxState !== "terminated" &&
      p.failedAtMs !== null &&
      nowMs - p.failedAtMs >= FAILED_SANDBOX_RETENTION_MS
    ) {
      return { kind: "terminate_sandbox", sandboxId: p.sandboxId };
    }
    if (p.sandboxId && p.sandboxState === "running") {
      return { kind: "suspend_sandbox", sandboxId: p.sandboxId };
    }
    return { kind: "wait", wakeAfterMs: 60 * 60 * 1000, reason: "failed_retention" };
  }

  if (p.stage === "merged") {
    if (p.postMergeWatch === "watching") {
      return { kind: "watch_main" };
    }
    if (p.postMergeWatch === "failed") {
      return { kind: "revert_merge" };
    }
    if (!p.doneAnnounced) {
      return { kind: "announce_done" };
    }
    if (p.sandboxId && p.sandboxState !== "terminated") {
      return { kind: "terminate_sandbox", sandboxId: p.sandboxId };
    }
    return { kind: "wait", wakeAfterMs: 60 * 60 * 1000, reason: "done" };
  }

  // Active turn running or awaiting revival.
  if (p.activeTurn && p.activeTurn.status !== "finished") {
    if (
      p.activeTurn.runStatus !== "pending" &&
      p.activeTurn.runStatus !== "running"
    ) {
      if (p.activeTurn.revivals >= 4) {
        return { kind: "fail_job", reason: "turn_revival_exhausted" };
      }
      return {
        kind: "revive_turn",
        turnId: p.activeTurn.id,
        generation: p.activeTurn.revivals + 1,
      };
    }
    return { kind: "wait", wakeAfterMs: 60_000, reason: "turn_running" };
  }

  // PR requested by completed turn takes priority so work reaches GitHub.
  if (p.prRequestedForTurn && p.prOpenedForTurn !== p.prRequestedForTurn) {
    return { kind: "open_pr", turnId: p.prRequestedForTurn };
  }

  // Initial dispatch.
  if (p.stage === "queued" && !p.activeTurn) {
    return { kind: "dispatch_turn", turnKind: "initial" };
  }

  // Human answers, steers, or hand-back turns.
  if (p.pendingAnswer) {
    return { kind: "dispatch_turn", turnKind: "answer" };
  }
  if (p.pendingSteer) {
    return { kind: "dispatch_turn", turnKind: "steer" };
  }
  if (p.pendingHandbackTurn && !p.takenOver) {
    return { kind: "dispatch_turn", turnKind: "handback" };
  }

  // Waiting for human: suspend running sandbox immediately to use 0 CPU/RAM.
  if (p.stage === "waiting") {
    if (p.sandboxId && p.sandboxState === "running") {
      return { kind: "suspend_sandbox", sandboxId: p.sandboxId };
    }
    return { kind: "wait", wakeAfterMs: 5 * 60_000, reason: "waiting_human" };
  }

  // PR lifecycle.
  if (p.stage === "pr" && p.prNumber !== null) {
    if (p.prHeadSha && p.checksStartedForSha !== p.prHeadSha) {
      return { kind: "start_checks", sha: p.prHeadSha };
    }
    if (!p.takenOver) {
      if (p.hasConflict) {
        return { kind: "dispatch_turn", turnKind: "conflict" };
      }
      if (p.reviewRequestedChanges) {
        return { kind: "dispatch_turn", turnKind: "review" };
      }
      if (p.ciStatus === "failed" && p.ciFixAttempts < p.maxCiFixAttempts) {
        return { kind: "dispatch_turn", turnKind: "ci_fix" };
      }
      const decision = decideMerge(p.autonomy, p.assessment, p.mergeChecks);
      if (decision.kind === "merge") {
        return { kind: "merge_pr", reason: decision.reason };
      }
    }
    if (p.sandboxId && p.sandboxState === "running" && p.ciStatus !== "pending") {
      return { kind: "suspend_sandbox", sandboxId: p.sandboxId };
    }
    return { kind: "observe_pr" };
  }

  return { kind: "wait", wakeAfterMs: 60_000, reason: "idle" };
}

export function isTerminalWait(
  step: JobStep,
  p: Pick<JobProgress, "sandboxId" | "sandboxState">,
): boolean {
  if (step.kind !== "wait") return false;
  if (step.reason === "done") return true;
  if (step.reason === "failed_retention" && (!p.sandboxId || p.sandboxState === "terminated")) {
    return true;
  }
  return false;
}
