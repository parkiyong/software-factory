import type { IssueSourceAdapter } from "./adapter.js";

export class DashboardSourceAdapter implements IssueSourceAdapter {
  public readonly kind = "dashboard";
  public readonly displayName = "Dashboard";

  async isConfigured(): Promise<boolean> {
    return true;
  }

  async pollReady() {
    return [];
  }

  async pollReplies() {
    return [];
  }

  async pollStopped() {
    return [];
  }

  async announceClaim(): Promise<void> {}
  async postQuestion(): Promise<void> {}
  async markDone(): Promise<void> {}
  async markFailed(): Promise<void> {}
}
