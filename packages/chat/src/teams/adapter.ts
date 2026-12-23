import type { ChatActionResult, ChatAdapter, ChatMessageRef, ChatNotification } from "../adapter.js";
import { buildTeamsAdaptiveCard } from "./cards.js";

export interface TeamsConfig {
  mode: "outbound_webhook" | "bot";
  webhookUrl?: string;
  botAppId?: string;
  botAppSecret?: string;
  serviceUrl?: string;
  conversationId?: string;
}

export class TeamsChatAdapter implements ChatAdapter {
  public readonly kind = "teams";
  public readonly displayName = "Microsoft Teams";
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly config: TeamsConfig | null,
    opts: { fetchFn?: typeof fetch } = {},
  ) {
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  async isConfigured(): Promise<boolean> {
    if (!this.config) return false;
    return this.config.mode === "outbound_webhook"
      ? Boolean(this.config.webhookUrl)
      : Boolean(this.config.botAppId && this.config.botAppSecret);
  }

  async notifyJobEvent(notification: ChatNotification): Promise<ChatMessageRef | null> {
    if (!this.config) return null;
    const interactive = this.config.mode === "bot";
    const card = buildTeamsAdaptiveCard(notification, { interactive });

    if (this.config.mode === "outbound_webhook" && this.config.webhookUrl) {
      const res = await this.fetchFn(this.config.webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(card),
      });
      if (!res.ok) {
        throw new Error(`Teams Workflows webhook returned ${res.status}`);
      }
      return { chatKind: "teams" };
    }

    if (this.config.mode === "bot" && this.config.serviceUrl && this.config.conversationId) {
      const url = `${this.config.serviceUrl.replace(/\/+$/, "")}/v3/conversations/${encodeURIComponent(this.config.conversationId)}/activities`;
      const res = await this.fetchFn(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(card),
      });
      if (!res.ok) {
        throw new Error(`Teams Bot API returned ${res.status}`);
      }
      const data = (await res.json()) as { id?: string };
      return { chatKind: "teams", conversationId: this.config.conversationId, activityId: data.id };
    }

    return null;
  }

  async updateNotification(ref: ChatMessageRef, notification: ChatNotification): Promise<void> {
    if (!this.config || this.config.mode !== "bot" || !this.config.serviceUrl || !ref.conversationId || !ref.activityId) {
      return;
    }
    const card = buildTeamsAdaptiveCard(notification, { interactive: false });
    const url = `${this.config.serviceUrl.replace(/\/+$/, "")}/v3/conversations/${encodeURIComponent(ref.conversationId)}/activities/${encodeURIComponent(ref.activityId)}`;
    await this.fetchFn(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(card),
    });
  }

  async handleIncomingAction(rawBody: string): Promise<ChatActionResult> {
    const payload = JSON.parse(rawBody) as {
      type?: string;
      text?: string;
      from?: { name?: string; id?: string };
      value?: { action?: { verb?: string; data?: Record<string, unknown> } } | Record<string, unknown>;
    };
    const author = payload.from?.name ?? payload.from?.id ?? "teams-user";

    if (payload.type === "message" && typeof payload.text === "string") {
      const trimmed = payload.text.trim();
      const match = /^\/factory\s+([\s\S]+)$/i.exec(trimmed);
      if (match?.[1]) {
        return { kind: "new_job", task: match[1].trim(), author };
      }
      return { kind: "ignore", reason: "not_a_factory_command" };
    }

    if (payload.type === "invoke" && payload.value && typeof payload.value === "object") {
      const actionObj = (payload.value as { action?: { verb?: string; data?: Record<string, unknown> } }).action;
      const data = actionObj?.data ?? (payload.value as Record<string, unknown>);
      const kind = String(actionObj?.verb ?? data.action ?? "");
      const jobId = typeof data.jobId === "string" ? data.jobId : "";
      if (!jobId) return { kind: "ignore", reason: "missing_job_id" };
      if (kind === "answer" && typeof data.text === "string") {
        return { kind: "answer", jobId, text: data.text, author };
      }
      if (kind === "merge") {
        return { kind: "merge", jobId, author };
      }
      if (kind === "retry") {
        return { kind: "retry", jobId, author };
      }
      if (kind === "request_changes" && typeof data.text === "string") {
        return { kind: "request_changes", jobId, text: data.text, author };
      }
    }

    return { kind: "ignore", reason: "unhandled_activity" };
  }
}
