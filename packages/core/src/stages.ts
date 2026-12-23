import { z } from "zod";
import { STAGES, type Stage } from "./ids.js";

export const REPORTED_STAGES = [
  "triage",
  "investigating",
  "implementing",
  "verifying",
  "pr",
] as const;
export const ReportedStage = z.enum(REPORTED_STAGES);
export type ReportedStage = z.infer<typeof ReportedStage>;

export const STAGE_ORDER: readonly Stage[] = STAGES;

export const TERMINAL_STAGES: ReadonlySet<Stage> = new Set(["merged", "failed"]);
export const WORKING_STAGES: ReadonlySet<Stage> = new Set([
  "queued",
  "triage",
  "investigating",
  "implementing",
  "verifying",
  "pr",
]);

export const STAGE_CAUSES = [
  "claimed",
  "agent_report",
  "question_asked",
  "answered",
  "pr_opened",
  "ci_failed",
  "conflict",
  "review_changes",
  "merged",
  "turn_failed",
  "stopped",
  "retry",
  "reverted",
] as const;
export const StageCause = z.enum(STAGE_CAUSES);
export type StageCause = z.infer<typeof StageCause>;

export const STAGE_TRANSITIONS: Readonly<Record<Stage, readonly Stage[]>> = {
  queued: ["triage", "investigating", "implementing", "waiting", "failed"],
  triage: ["investigating", "implementing", "verifying", "pr", "waiting", "failed"],
  investigating: ["implementing", "verifying", "pr", "waiting", "failed"],
  implementing: ["verifying", "pr", "waiting", "failed"],
  verifying: ["implementing", "pr", "waiting", "failed"],
  pr: ["implementing", "verifying", "waiting", "merged", "failed"],
  waiting: ["triage", "investigating", "implementing", "verifying", "pr", "merged", "failed"],
  merged: ["implementing", "failed"],
  failed: ["queued"],
};

export type StageDecision =
  | { kind: "apply"; from: Stage; to: Stage; cause: StageCause }
  | { kind: "noop"; stage: Stage }
  | { kind: "reject"; from: Stage; to: Stage; cause: StageCause; reason: string };

export function decideStage(from: Stage, to: Stage, cause: StageCause): StageDecision {
  if (from === to) {
    return { kind: "noop", stage: from };
  }
  const allowed = STAGE_TRANSITIONS[from];
  if (!allowed.includes(to)) {
    return {
      kind: "reject",
      from,
      to,
      cause,
      reason: `transition ${from} -> ${to} (${cause}) is not allowed`,
    };
  }
  if (to === "queued" && cause !== "retry") {
    return {
      kind: "reject",
      from,
      to,
      cause,
      reason: `only retry may move a job back to queued`,
    };
  }
  if (to === "merged" && cause !== "merged") {
    return {
      kind: "reject",
      from,
      to,
      cause,
      reason: `only merged cause may enter merged stage`,
    };
  }
  return { kind: "apply", from, to, cause };
}

export function isTerminalStage(stage: Stage): boolean {
  return TERMINAL_STAGES.has(stage);
}
