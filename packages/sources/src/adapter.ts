import type { HarnessId } from "@factory/core";

export interface TicketRef {
  source: string;
  externalId: string;
  repo: string;
  issueNumber?: number;
  url?: string | null;
}

export interface IncomingTicket {
  source: string;
  externalId: string;
  jobKey: string;
  repo: string;
  title: string;
  description: string;
  url: string | null;
  harnessOverride?: HarnessId;
  modelOverride?: string;
  authorLogin?: string;
}

export interface IncomingReply {
  source: string;
  externalId: string;
  replyId: string;
  author: string;
  text: string;
  createdAt: string;
}

export interface StoppedTicket {
  source: string;
  externalId: string;
  reason: string;
}

export interface TrackedTicket {
  source: string;
  externalId: string;
  repo: string;
  issueNumber?: number;
  questionAskedAtIso?: string;
}

export interface RawWebhookRequest {
  deliveryId: string;
  event: string;
  rawBody: string;
  signatureHeader: string | null;
}

export type SourceEvent =
  | { kind: "ticket_ready"; ticket: IncomingTicket }
  | { kind: "reply"; reply: IncomingReply }
  | { kind: "stopped"; stopped: StoppedTicket }
  | { kind: "ignore"; reason: string };

export interface IssueSourceAdapter {
  readonly kind: string;
  readonly displayName: string;
  isConfigured(): Promise<boolean>;
  verifyAndParseWebhook?(req: RawWebhookRequest): Promise<SourceEvent[]>;
  pollReady(repos: readonly string[]): Promise<IncomingTicket[]>;
  pollReplies(tickets: readonly TrackedTicket[]): Promise<IncomingReply[]>;
  pollStopped(tickets: readonly TrackedTicket[]): Promise<StoppedTicket[]>;
  announceClaim(ticket: TicketRef, jobUrl: string, eventId: string): Promise<void>;
  postQuestion(ticket: TicketRef, prompt: string, options: readonly string[], eventId: string): Promise<void>;
  markDone(ticket: TicketRef, prUrl: string, eventId: string): Promise<void>;
  markFailed(ticket: TicketRef, reason: string, eventId: string): Promise<void>;
}

export class SourceRegistry {
  private readonly adapters = new Map<string, IssueSourceAdapter>();

  register(adapter: IssueSourceAdapter): this {
    this.adapters.set(adapter.kind, adapter);
    return this;
  }

  get(kind: string): IssueSourceAdapter | undefined {
    return this.adapters.get(kind);
  }

  all(): IssueSourceAdapter[] {
    return [...this.adapters.values()];
  }
}
