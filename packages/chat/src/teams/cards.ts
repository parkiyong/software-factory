import type { ChatNotification, ChatNotificationKind } from "../adapter.js";

const HEADING: Readonly<Record<ChatNotificationKind, { label: string; color: string }>> = {
  claimed: { label: "Job picked up", color: "Default" },
  question: { label: "Needs your answer", color: "Accent" },
  pr_review: { label: "PR ready for review", color: "Accent" },
  merged: { label: "Merged", color: "Good" },
  failed: { label: "Job failed", color: "Attention" },
  revert_failed: { label: "Auto-revert failed", color: "Attention" },
};

export interface AdaptiveCardEnvelope {
  type: "message";
  attachments: Array<{
    contentType: "application/vnd.microsoft.card.adaptive";
    content: Record<string, unknown>;
  }>;
}

export function buildTeamsAdaptiveCard(
  notification: ChatNotification,
  opts: { interactive?: boolean } = {},
): AdaptiveCardEnvelope {
  const meta = HEADING[notification.kind];
  const body: Array<Record<string, unknown>> = [
    {
      type: "TextBlock",
      text: `${meta.label} · ${notification.jobKey}`,
      weight: "Bolder",
      size: "Medium",
      color: meta.color,
    },
    {
      type: "TextBlock",
      text: notification.title,
      wrap: true,
      weight: "Bolder",
    },
    {
      type: "FactSet",
      facts: [{ title: "Repository", value: notification.repo }],
    },
    {
      type: "TextBlock",
      text: notification.summary,
      wrap: true,
    },
  ];

  const actions: Array<Record<string, unknown>> = [
    {
      type: "Action.OpenUrl",
      title: "Open Job",
      url: notification.jobUrl,
    },
  ];

  if (notification.kind === "question" || notification.kind === "pr_review" || notification.kind === "failed" || notification.kind === "revert_failed") {
    actions.push({
      type: "Action.OpenUrl",
      title: "Open Inbox",
      url: notification.inboxUrl,
    });
  }

  if (notification.prUrl) {
    actions.push({
      type: "Action.OpenUrl",
      title: "View PR",
      url: notification.prUrl,
    });
  }

  if (opts.interactive) {
    if (notification.kind === "question" && notification.options && notification.options.length > 0) {
      for (const option of notification.options.slice(0, 3)) {
        actions.push({
          type: "Action.Execute",
          title: option,
          verb: "answer",
          data: { action: "answer", jobId: notification.jobId, text: option },
        });
      }
    } else if (notification.kind === "pr_review") {
      actions.push({
        type: "Action.Execute",
        title: "Approve & Merge",
        verb: "merge",
        data: { action: "merge", jobId: notification.jobId },
      });
    } else if (notification.kind === "failed" || notification.kind === "revert_failed") {
      actions.push({
        type: "Action.Execute",
        title: "Retry",
        verb: "retry",
        data: { action: "retry", jobId: notification.jobId },
      });
    }
  }

  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.5",
          body,
          actions,
        },
      },
    ],
  };
}
