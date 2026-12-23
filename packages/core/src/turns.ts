import { z } from "zod";
import type { SandboxId, TurnId } from "./ids.js";

export const TURN_KINDS = [
  "initial",
  "answer",
  "steer",
  "ci_fix",
  "conflict",
  "review",
  "handback",
  "onboarding",
] as const;
export const TurnKind = z.enum(TURN_KINDS);
export type TurnKind = z.infer<typeof TurnKind>;

export const TURN_OUTCOMES = [
  "completed",
  "waiting",
  "pr_requested",
  "interrupted",
  "steered",
  "stopped",
  "failed",
  "timed_out",
] as const;
export const TurnOutcome = z.enum(TURN_OUTCOMES);
export type TurnOutcome = z.infer<typeof TurnOutcome>;

export const TURN_DEADLINE_MS = 3 * 60 * 60 * 1000; // 3 hours
export const MAX_TURN_REVIVALS = 4;

export interface TurnProgress {
  turnId: TurnId;
  kind: TurnKind;
  sandboxId: SandboxId | null;
  sandboxReady: boolean;
  driverInstalled: boolean;
  inputWritten: boolean;
  driverStarted: boolean;
  lastSeq: number;
  startedAtMs: number | null;
  stopRequested: boolean;
  interruptRequested: boolean;
  steerPending: boolean;
  endedOutcome: TurnOutcome | null;
  recordedFinished: boolean;
}

export type TurnStep =
  | { kind: "ensure_sandbox" }
  | { kind: "install_driver" }
  | { kind: "write_input" }
  | { kind: "start_driver" }
  | { kind: "send_control"; control: "stop" | "interrupt" | "steer" }
  | { kind: "follow_log"; afterSeq: number }
  | { kind: "record_finish"; outcome: TurnOutcome }
  | { kind: "finished"; outcome: TurnOutcome };

export function nextTurnStep(progress: TurnProgress, nowMs: number): TurnStep {
  if (progress.endedOutcome !== null) {
    return progress.recordedFinished
      ? { kind: "finished", outcome: progress.endedOutcome }
      : { kind: "record_finish", outcome: progress.endedOutcome };
  }
  if (progress.startedAtMs !== null && nowMs - progress.startedAtMs >= TURN_DEADLINE_MS) {
    return { kind: "record_finish", outcome: "timed_out" };
  }
  if (!progress.sandboxReady || !progress.sandboxId) {
    return { kind: "ensure_sandbox" };
  }
  if (!progress.driverInstalled) {
    return { kind: "install_driver" };
  }
  if (!progress.inputWritten) {
    return { kind: "write_input" };
  }
  if (!progress.driverStarted) {
    return { kind: "start_driver" };
  }
  if (progress.stopRequested) {
    return { kind: "send_control", control: "stop" };
  }
  if (progress.interruptRequested) {
    return { kind: "send_control", control: "interrupt" };
  }
  if (progress.steerPending) {
    return { kind: "send_control", control: "steer" };
  }
  return { kind: "follow_log", afterSeq: progress.lastSeq };
}

export type ReviveDecision =
  | { kind: "none" }
  | { kind: "revive"; generation: number }
  | { kind: "fail"; reason: string };

export function decideRevive(params: {
  turnStatus: "pending" | "running" | "finished";
  runStatus: "pending" | "running" | "succeeded" | "failed" | "canceled" | "missing";
  revivals: number;
}): ReviveDecision {
  if (params.turnStatus === "finished") return { kind: "none" };
  if (params.runStatus === "pending" || params.runStatus === "running") {
    return { kind: "none" };
  }
  if (params.revivals >= MAX_TURN_REVIVALS) {
    return {
      kind: "fail",
      reason: `turn lost its runner ${params.revivals} times and exceeded revival budget`,
    };
  }
  return { kind: "revive", generation: params.revivals + 1 };
}
