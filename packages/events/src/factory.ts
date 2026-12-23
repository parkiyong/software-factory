import {
  AutonomyMode,
  HarnessId,
  MergeAssessment,
  Stage,
  StageCause,
  TurnKind,
  TurnOutcome,
} from "@factory/core";
import { z } from "zod";
import { defineEvent } from "./define.js";
import { COMMAND_OUTPUT_MAX_BYTES, PREVIEW_MAX, TEXT_MAX, TITLE_MAX } from "./limits.js";

export const EvidenceRecord = z.strictObject({
  stored: z.array(
    z.strictObject({
      name: z.string(),
      blobSha: z.string(),
      sha256: z.string(),
      sizeBytes: z.number().int().nonnegative(),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      caption: z.string(),
      commitSha: z.string(),
      ref: z.string(),
    }),
  ),
  rejected: z.array(
    z.strictObject({
      name: z.string(),
      reason: z.string(),
    }),
  ),
});

export const FACTORY_EVENT_SPECS = [
  defineEvent({
    type: "job.claimed",
    stream: "job",
    human: true,
    schema: z.strictObject({
      jobId: z.string(),
      jobKey: z.string(),
      source: z.string(),
      externalId: z.string(),
      sourceUrl: z.string().nullable().default(null),
      repo: z.string(),
      title: z.string().max(TITLE_MAX),
      description: z.string().max(TEXT_MAX),
      harness: HarnessId,
      model: z.string().nullable(),
      branch: z.string(),
    }),
  }),
  defineEvent({
    type: "job.stage_changed",
    stream: "job",
    schema: z.strictObject({
      from: Stage,
      to: Stage,
      cause: StageCause,
      summary: z.string().max(PREVIEW_MAX).optional(),
    }),
  }),
  defineEvent({
    type: "job.taken_over",
    stream: "job",
    human: true,
    schema: z.strictObject({
      forced: z.boolean().default(false),
    }),
  }),
  defineEvent({
    type: "job.handed_back",
    stream: "job",
    human: true,
    schema: z.strictObject({
      note: z.string().max(TEXT_MAX).nullable().default(null),
      startsTurn: z.boolean().default(false),
    }),
  }),
  defineEvent({
    type: "job.dismissed",
    stream: "job",
    human: true,
    schema: z.strictObject({
      itemKey: z.string(),
    }),
  }),
  defineEvent({
    type: "job.stopped",
    stream: "job",
    human: true,
    schema: z.strictObject({
      reason: z.string().max(PREVIEW_MAX),
    }),
  }),
  defineEvent({
    type: "job.archived",
    stream: "job",
    schema: z.strictObject({
      archivedAtMs: z.number().int(),
    }),
  }),
  defineEvent({
    type: "attempt.opened",
    stream: "attempt",
    human: true,
    schema: z.strictObject({
      jobId: z.string(),
      attempt: z.number().int().positive(),
      branch: z.string(),
      note: z.string().max(TEXT_MAX).nullable().default(null),
    }),
  }),
  defineEvent({
    type: "sandbox.allocated",
    stream: "attempt",
    schema: z.strictObject({
      jobId: z.string(),
      attempt: z.number().int().positive(),
      sandboxId: z.string(),
      snapshotId: z.string().nullable(),
    }),
  }),
  defineEvent({
    type: "sandbox.state_changed",
    stream: "attempt",
    schema: z.strictObject({
      jobId: z.string(),
      attempt: z.number().int().positive(),
      sandboxId: z.string(),
      state: z.enum(["creating", "running", "suspended", "terminated", "errored"]),
    }),
  }),
  defineEvent({
    type: "turn.requested",
    stream: "attempt",
    schema: z.strictObject({
      turnId: z.string(),
      jobId: z.string(),
      attempt: z.number().int().positive(),
      n: z.number().int().positive(),
      kind: TurnKind,
      harness: HarnessId,
      model: z.string().nullable(),
      promptNote: z.string().max(TEXT_MAX).nullable().default(null),
    }),
  }),
  defineEvent({
    type: "turn.dispatched",
    stream: "attempt",
    schema: z.strictObject({
      turnId: z.string(),
      runId: z.string(),
      generation: z.number().int().positive(),
    }),
  }),
  defineEvent({
    type: "turn.finished",
    stream: "attempt",
    schema: z.strictObject({
      turnId: z.string(),
      jobId: z.string(),
      attempt: z.number().int().positive(),
      outcome: TurnOutcome,
      sessionId: z.string().nullable().default(null),
      assessment: MergeAssessment.nullable().default(null),
      error: z.string().max(2000).nullable().default(null),
      inputTokens: z.number().int().nonnegative().default(0),
      outputTokens: z.number().int().nonnegative().default(0),
      cacheReadTokens: z.number().int().nonnegative().default(0),
      cacheWriteTokens: z.number().int().nonnegative().default(0),
      costUsd: z.number().nonnegative().nullable().default(null),
    }),
  }),
  defineEvent({
    type: "answer.submitted",
    stream: "job",
    human: true,
    schema: z.strictObject({
      text: z.string().min(1).max(TEXT_MAX),
      via: z.string().default("dashboard"),
    }),
  }),
  defineEvent({
    type: "steer.requested",
    stream: "job",
    human: true,
    schema: z.strictObject({
      text: z.string().min(1).max(TEXT_MAX),
      reviewComments: z
        .array(
          z.strictObject({
            path: z.string(),
            line: z.number().int().positive().nullable(),
            body: z.string().max(4000),
          }),
        )
        .default([]),
    }),
  }),
  defineEvent({
    type: "interrupt.requested",
    stream: "job",
    human: true,
    schema: z.strictObject({
      turnId: z.string(),
    }),
  }),
  defineEvent({
    type: "command.requested",
    stream: "command",
    human: true,
    schema: z.strictObject({
      jobId: z.string(),
      attempt: z.number().int().positive(),
      commandId: z.string(),
      command: z.string().min(1).max(4000),
    }),
  }),
  defineEvent({
    type: "command.finished",
    stream: "command",
    schema: z.strictObject({
      jobId: z.string(),
      attempt: z.number().int().positive(),
      commandId: z.string(),
      exitCode: z.number().int().nullable(),
      output: z.string().max(COMMAND_OUTPUT_MAX_BYTES),
      status: z.enum(["succeeded", "failed", "timed_out", "lost"]),
    }),
  }),
  defineEvent({
    type: "pr.pushing",
    stream: "attempt",
    schema: z.strictObject({
      jobId: z.string(),
      attempt: z.number().int().positive(),
      turnId: z.string(),
      headSha: z.string(),
      branch: z.string(),
    }),
  }),
  defineEvent({
    type: "pr.opened",
    stream: "attempt",
    schema: z.strictObject({
      jobId: z.string(),
      attempt: z.number().int().positive(),
      turnId: z.string(),
      number: z.number().int().positive(),
      url: z.string().url(),
      headSha: z.string(),
      branch: z.string(),
      evidence: EvidenceRecord.optional(),
    }),
  }),
  defineEvent({
    type: "checks.finished",
    stream: "attempt",
    schema: z.strictObject({
      jobId: z.string(),
      attempt: z.number().int().positive(),
      sha: z.string(),
      passed: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
      status: z.enum(["passed", "failed", "error"]),
      summary: z.string().max(TEXT_MAX),
    }),
  }),
  defineEvent({
    type: "merge.recorded",
    stream: "job",
    human: true,
    schema: z.strictObject({
      attempt: z.number().int().positive(),
      prNumber: z.number().int().positive(),
      sha: z.string(),
      headSha: z.string(),
      mainBeforeSha: z.string().nullable(),
      via: z.enum(["factory", "human"]),
    }),
  }),
  defineEvent({
    type: "revert.recorded",
    stream: "job",
    schema: z.strictObject({
      prNumber: z.number().int().positive(),
      revertPrNumber: z.number().int().positive().nullable(),
      status: z.enum(["watching", "green", "reverted", "revert_failed"]),
      reason: z.string().max(PREVIEW_MAX).nullable().default(null),
    }),
  }),
  defineEvent({
    type: "delivery.recorded",
    stream: "delivery",
    schema: z.strictObject({
      source: z.string(),
      deliveryId: z.string(),
      event: z.string(),
      accepted: z.boolean(),
    }),
  }),
  defineEvent({
    type: "repo.added",
    stream: "repo",
    human: true,
    schema: z.strictObject({ repo: z.string() }),
  }),
  defineEvent({
    type: "repo.enabled_changed",
    stream: "repo",
    human: true,
    schema: z.strictObject({ repo: z.string(), enabled: z.boolean() }),
  }),
  defineEvent({
    type: "repo.policy_changed",
    stream: "repo",
    human: true,
    schema: z.strictObject({
      repo: z.string(),
      autonomy: AutonomyMode,
      requireReview: z.boolean(),
      defaultHarness: HarnessId.nullable(),
      defaultModel: z.string().nullable(),
      maxInFlight: z.number().int().positive().nullable(),
    }),
  }),
  defineEvent({
    type: "repo.secret_saved",
    stream: "repo",
    human: true,
    schema: z.strictObject({ repo: z.string(), name: z.string(), allowInChecks: z.boolean() }),
  }),
  defineEvent({
    type: "repo.secret_removed",
    stream: "repo",
    human: true,
    schema: z.strictObject({ repo: z.string(), name: z.string() }),
  }),
  defineEvent({
    type: "settings.changed",
    stream: "settings",
    human: true,
    schema: z.strictObject({
      defaultHarness: HarnessId,
      defaultModel: z.string().nullable(),
      maxInFlight: z.number().int().positive(),
      computeUsdPerHour: z.number().nonnegative(),
    }),
  }),
  defineEvent({
    type: "harness.connected",
    stream: "settings",
    human: true,
    schema: z.strictObject({ harness: HarnessId, method: z.string() }),
  }),
  defineEvent({
    type: "harness.disconnected",
    stream: "settings",
    human: true,
    schema: z.strictObject({ harness: HarnessId }),
  }),
  defineEvent({
    type: "source.saved",
    stream: "source",
    human: true,
    schema: z.strictObject({ kind: z.string() }),
  }),
  defineEvent({
    type: "chat.saved",
    stream: "chat",
    human: true,
    schema: z.strictObject({ kind: z.string(), mode: z.string() }),
  }),
  defineEvent({
    type: "key_backup.confirmed",
    stream: "setup",
    human: true,
    schema: z.strictObject({ confirmedAtMs: z.number().int() }),
  }),
] as const;
