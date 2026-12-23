import { MergeAssessment, ReportedStage, TurnOutcome } from "@factory/core";
import { z } from "zod";
import { defineEvent } from "./define.js";
import { PREVIEW_MAX, SCREENSHOT_LIMITS, TEXT_MAX, TITLE_MAX } from "./limits.js";

export const ScreenshotClaim = z.strictObject({
  name: z.string().regex(/^[A-Za-z0-9_.-]+\.png$/, "expected safe .png filename"),
  caption: z.string().max(SCREENSHOT_LIMITS.captionMax),
});
export type ScreenshotClaim = z.infer<typeof ScreenshotClaim>;

export const StageReport = z.strictObject({
  stage: ReportedStage,
  summary: z.string().min(1).max(PREVIEW_MAX),
});
export type StageReport = z.infer<typeof StageReport>;

export const PrRequest = z.strictObject({
  title: z.string().min(1).max(TITLE_MAX),
  body: z.string().max(TEXT_MAX),
  screenshots: z.array(ScreenshotClaim).max(SCREENSHOT_LIMITS.count).default([]),
});
export type PrRequest = z.infer<typeof PrRequest>;

export const QuestionAsked = z.strictObject({
  prompt: z.string().min(1).max(2000),
  options: z.array(z.string().min(1).max(200)).max(6).default([]),
});
export type QuestionAsked = z.infer<typeof QuestionAsked>;

export const AGENT_EVENT_SPECS = [
  defineEvent({
    type: "turn.started",
    stream: "turn",
    line: true,
    schema: z.strictObject({
      harness: z.string(),
      model: z.string().nullable(),
      sessionId: z.string().nullable(),
    }),
  }),
  defineEvent({
    type: "stage.reported",
    stream: "turn",
    line: true,
    schema: StageReport,
  }),
  defineEvent({
    type: "agent.plan",
    stream: "turn",
    line: true,
    schema: z.strictObject({
      steps: z.array(
        z.strictObject({
          title: z.string().max(PREVIEW_MAX),
          status: z.enum(["pending", "in_progress", "done", "skipped"]),
        }),
      ),
    }),
  }),
  defineEvent({
    type: "agent.text",
    stream: "turn",
    line: true,
    schema: z.strictObject({
      text: z.string().max(TEXT_MAX),
      role: z.enum(["assistant", "thought"]).default("assistant"),
    }),
  }),
  defineEvent({
    type: "tool.started",
    stream: "turn",
    line: true,
    schema: z.strictObject({
      callId: z.string().max(128),
      name: z.string().max(128),
      kind: z.enum(["execute", "edit", "read", "search", "mcp", "other"]),
      title: z.string().max(PREVIEW_MAX),
    }),
  }),
  defineEvent({
    type: "tool.finished",
    stream: "turn",
    line: true,
    schema: z.strictObject({
      callId: z.string().max(128),
      status: z.enum(["ok", "error"]),
      output: z.string().max(TEXT_MAX).optional(),
    }),
  }),
  defineEvent({
    type: "question.asked",
    stream: "turn",
    line: true,
    schema: QuestionAsked,
  }),
  defineEvent({
    type: "pr.requested",
    stream: "turn",
    line: true,
    schema: PrRequest,
  }),
  defineEvent({
    type: "assessment.reported",
    stream: "turn",
    line: true,
    schema: MergeAssessment,
  }),
  defineEvent({
    type: "usage.reported",
    stream: "turn",
    line: true,
    schema: z.strictObject({
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      cacheReadTokens: z.number().int().nonnegative().default(0),
      cacheWriteTokens: z.number().int().nonnegative().default(0),
      costUsd: z.number().nonnegative().nullable().default(null),
    }),
  }),
  defineEvent({
    type: "turn.ended",
    stream: "turn",
    line: true,
    schema: z.strictObject({
      outcome: TurnOutcome,
      sessionId: z.string().nullable().default(null),
      summary: z.string().max(2000).optional(),
      error: z.string().max(2000).optional(),
    }),
  }),
] as const;
