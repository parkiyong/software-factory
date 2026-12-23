import { z } from "zod";
import type { AutonomyMode } from "./ids.js";

export const MergeAssessment = z.strictObject({
  confident: z.boolean(),
  riskLevel: z.enum(["low", "medium", "high"]),
  summary: z.string().min(1).max(2000),
  testsRan: z.array(z.string().max(500)).max(50).default([]),
});
export type MergeAssessment = z.infer<typeof MergeAssessment>;

export interface MergeHardChecks {
  prOpen: boolean;
  headShaMatches: boolean;
  githubChecksGreen: boolean;
  recipeChecksPassed: boolean;
  mergeableClean: boolean;
  requiredReviewMet: boolean;
  takenOver: boolean;
  unpushedCommands: number;
}

export type MergeDecision =
  | { kind: "merge"; reason: string }
  | { kind: "wait_human"; blockers: string[] }
  | { kind: "wait_checks"; blockers: string[] };

export function decideMerge(
  autonomy: AutonomyMode,
  assessment: MergeAssessment | null,
  checks: MergeHardChecks,
): MergeDecision {
  if (!checks.prOpen) {
    return { kind: "wait_human", blockers: ["No open pull request"] };
  }
  if (checks.takenOver) {
    return { kind: "wait_human", blockers: ["Job is currently taken over by an operator"] };
  }
  if (checks.unpushedCommands > 0) {
    return { kind: "wait_human", blockers: ["Manual commands ran after the last pushed turn"] };
  }

  const pending: string[] = [];
  if (!checks.headShaMatches) pending.push("PR head SHA has not been verified yet");
  if (!checks.githubChecksGreen) pending.push("GitHub checks are not all green at head SHA");
  if (!checks.recipeChecksPassed) pending.push("Repository recipe checks have not passed at head SHA");
  if (!checks.mergeableClean) pending.push("Pull request is not cleanly mergeable");

  if (pending.length > 0) {
    return { kind: "wait_checks", blockers: pending };
  }

  const humanBlockers: string[] = [];
  if (!checks.requiredReviewMet) humanBlockers.push("Required review approval is missing");
  if (autonomy === "off") humanBlockers.push("Auto-merge is disabled for this repository");
  if (autonomy === "trial") humanBlockers.push("Repository autonomy is set to Trial");
  if (!assessment) {
    humanBlockers.push("Agent has not submitted a merge assessment");
  } else if (!assessment.confident) {
    humanBlockers.push("Agent did not report confidence to auto-merge");
  } else if (assessment.riskLevel === "high") {
    humanBlockers.push("Agent flagged this change as high risk");
  }

  if (humanBlockers.length > 0) {
    return { kind: "wait_human", blockers: humanBlockers };
  }

  return { kind: "merge", reason: assessment?.summary ?? "All merge gates passed" };
}
