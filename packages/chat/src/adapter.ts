export type ChatNotificationKind =
  | "claimed"
  | "question"
  | "pr_review"
  | "merged"
  | "failed"
  | "revert_failed";

export interface ChatNotification {
  jobId: string;
  jobKey: string;
  title: string;
  repo: string;
  kind: ChatNotificationKind;
  summary: string;
  options?: readonly string[];
  prUrl?: string | null;
  jobUrl: string;
  inboxUrl: string;
}

export interface ChatMessageRef {
  chatKind: string;
  conversationId?: string;
  activityId?: string;
}

export type ChatActionResult =
  | { kind: "new_job"; task: string; author: string }
  | { kind: "answer"; jobId: string; text: string; author: string }
  | { kind: "merge"; jobId: string; author: string }
  | { kind: "request_changes"; jobId: string; text: string; author: string }
  | { kind: "retry"; jobId: string; author: string }
  | { kind: "ignore"; reason: string };

export interface ChatAdapter {
  readonly kind: string;
  readonly displayName: string;
  isConfigured(): Promise<boolean>;
  notifyJobEvent(notification: ChatNotification): Promise<ChatMessageRef | null>;
  updateNotification?(ref: ChatMessageRef, notification: ChatNotification): Promise<void>;
  handleIncomingAction?(rawBody: string, headers: Record<string, string | undefined>): Promise<ChatActionResult>;
}

export class ChatRegistry {
  private readonly adapters = new Map<string, ChatAdapter>();

  register(adapter: ChatAdapter): this {
    this.adapters.set(adapter.kind, adapter);
    return this;
  }

  get(kind: string): ChatAdapter | undefined {
    return this.adapters.get(kind);
  }

  all(): ChatAdapter[] {
    return [...this.adapters.values()];
  }
}
