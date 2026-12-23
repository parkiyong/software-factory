import type { ActorId, HarnessId, JobId, RepoFullName, Stage } from "./ids.js";
import type { StageCause } from "./stages.js";

export const INBOX_FAILED_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export type CiState = "none" | "pending" | "green" | "failed";

export interface RecipeChecksSummary {
  passed: number;
  total: number;
  status: "passed" | "failed" | "running" | "none";
}

export type AttentionItem =
  | { kind: "question"; prompt: string; options: string[] }
  | { kind: "pr_review"; prNumber: number; prUrl: string; summary: string }
  | { kind: "failed"; reason: string; stopped: boolean }
  | { kind: "revert_failed"; prNumber: number; reason: string }
  | { kind: "taken_over"; by: ActorId };

export interface BoardCard {
  id: JobId;
  key: string;
  title: string;
  repo: RepoFullName;
  source: string;
  sourceUrl: string | null;
  harness: HarnessId;
  model: string | null;
  stage: Stage;
  stageCause: StageCause | null;
  stageAtMs: number;
  claimedAtMs: number;
  finishedAtMs: number | null;
  live: boolean;
  ci: CiState;
  prNumber: number | null;
  prUrl: string | null;
  checks: RecipeChecksSummary | null;
  driver: { by: ActorId; sinceMs: number } | null;
  attention: AttentionItem | null;
  dismissedItem: string | null;
  modelUsd: number | null;
  tokens: number;
  awakeSeconds: number;
  hasUnmeteredTurn: boolean;
  hasUnpricedTurn: boolean;
}

export type InboxItemKind = "question" | "pr_review" | "failed" | "revert_failed";

export interface InboxItem {
  key: string;
  jobId: JobId;
  jobKey: string;
  title: string;
  repo: RepoFullName;
  harness: HarnessId;
  model: string | null;
  kind: InboxItemKind;
  summary: string;
  options: string[];
  prNumber: number | null;
  prUrl: string | null;
  checks: RecipeChecksSummary | null;
  createdAtMs: number;
  priority: number;
}

export function itemKeyFor(card: BoardCard): string | null {
  if (!card.attention) return null;
  switch (card.attention.kind) {
    case "revert_failed":
      return `revert_failed:${card.id}:${card.attention.prNumber}`;
    case "question":
      return `question:${card.id}:${card.stageAtMs}`;
    case "pr_review":
      return `pr_review:${card.id}:${card.attention.prNumber}`;
    case "failed":
      return card.attention.stopped ? null : `failed:${card.id}:${card.stageAtMs}`;
    case "taken_over":
      return null;
  }
}

export function inboxOf(cards: readonly BoardCard[], nowMs: number): InboxItem[] {
  const items: InboxItem[] = [];
  for (const card of cards) {
    const att = card.attention;
    if (!att || att.kind === "taken_over") continue;
    if (att.kind === "failed") {
      if (att.stopped) continue;
      if (nowMs - card.stageAtMs > INBOX_FAILED_MAX_AGE_MS) continue;
    }
    const key = itemKeyFor(card);
    if (!key || card.dismissedItem === key) continue;

    const priority =
      att.kind === "revert_failed"
        ? 0
        : att.kind === "question"
          ? 1
          : att.kind === "failed"
            ? 2
            : 3;

    items.push({
      key,
      jobId: card.id,
      jobKey: card.key,
      title: card.title,
      repo: card.repo,
      harness: card.harness,
      model: card.model,
      kind: att.kind,
      summary:
        att.kind === "question"
          ? att.prompt
          : att.kind === "pr_review"
            ? att.summary
            : att.reason,
      options: att.kind === "question" ? att.options : [],
      prNumber: att.kind === "pr_review" || att.kind === "revert_failed" ? att.prNumber : card.prNumber,
      prUrl: att.kind === "pr_review" ? att.prUrl : card.prUrl,
      checks: card.checks,
      createdAtMs: card.stageAtMs,
      priority,
    });
  }

  return items.sort((a, b) => a.priority - b.priority || b.createdAtMs - a.createdAtMs);
}
