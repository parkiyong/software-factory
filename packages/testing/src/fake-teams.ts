import type { ChatAdapter, ChatMessageRef, ChatNotification } from "@factory/chat";

export class FakeTeamsAdapter implements ChatAdapter {
  public readonly kind = "teams";
  public readonly displayName = "Microsoft Teams (Fake)";
  public readonly notifications: ChatNotification[] = [];

  async isConfigured(): Promise<boolean> {
    return true;
  }

  async notifyJobEvent(notification: ChatNotification): Promise<ChatMessageRef> {
    this.notifications.push(notification);
    return { chatKind: "teams", activityId: `act-${this.notifications.length}` };
  }
}
