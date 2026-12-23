import { z } from "zod";

export const JobId = z.string().min(1).max(128).brand<"JobId">();
export type JobId = z.infer<typeof JobId>;

export const AttemptId = z.string().min(1).max(160).brand<"AttemptId">();
export type AttemptId = z.infer<typeof AttemptId>;

export const TurnId = z.string().min(1).max(180).brand<"TurnId">();
export type TurnId = z.infer<typeof TurnId>;

export const CommandId = z.string().min(1).max(180).brand<"CommandId">();
export type CommandId = z.infer<typeof CommandId>;

export const SandboxId = z.string().min(1).max(128).brand<"SandboxId">();
export type SandboxId = z.infer<typeof SandboxId>;

export const SnapshotId = z.string().min(1).max(200).brand<"SnapshotId">();
export type SnapshotId = z.infer<typeof SnapshotId>;

export const RepoFullName = z
  .string()
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "expected owner/repo")
  .brand<"RepoFullName">();
export type RepoFullName = z.infer<typeof RepoFullName>;

export const ActorId = z
  .string()
  .regex(/^(factory|operator:[A-Za-z0-9_.:@-]+|source:[a-z0-9_-]+:[A-Za-z0-9_.:@-]+)$/)
  .brand<"ActorId">();
export type ActorId = z.infer<typeof ActorId>;

export const FACTORY_ACTOR: ActorId = ActorId.parse("factory");

export const HARNESS_IDS = ["claude", "opencode", "antigravity", "cursor"] as const;
export const HarnessId = z.enum(HARNESS_IDS);
export type HarnessId = z.infer<typeof HarnessId>;

export const STAGES = [
  "queued",
  "triage",
  "investigating",
  "implementing",
  "verifying",
  "pr",
  "waiting",
  "merged",
  "failed",
] as const;
export const Stage = z.enum(STAGES);
export type Stage = z.infer<typeof Stage>;

export const AUTONOMY_MODES = ["off", "trial", "merge_when_confident"] as const;
export const AutonomyMode = z.enum(AUTONOMY_MODES);
export type AutonomyMode = z.infer<typeof AutonomyMode>;

export function attemptIdOf(job: JobId, attempt: number): AttemptId {
  return AttemptId.parse(`${job}#${attempt}`);
}

export function jobPath(id: string): string {
  return `/jobs/${encodeURIComponent(id)}`;
}

export function branchNameOf(jobKey: string, attempt: number): string {
  const safe = jobKey.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return `factory/${safe || "job"}-a${attempt}`;
}
