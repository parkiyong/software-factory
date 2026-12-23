import type { GitHostAdapter } from "@factory/git-host";
import type {
  IncomingReply,
  IncomingTicket,
  IssueSourceAdapter,
  RawWebhookRequest,
  SourceEvent,
  StoppedTicket,
  TicketRef,
  TrackedTicket,
} from "./adapter.js";
import { parseLabelOverrides } from "./intake.js";

const MARKER_PREFIX = "<!-- factory:event:";
const markerFor = (eventId: string) => `${MARKER_PREFIX}${eventId} -->`;

export interface GitHubIssuesOptions {
  label?: string;
  failedLabel?: string;
  webhookSecret?: string;
}

export class GitHubIssuesSourceAdapter implements IssueSourceAdapter {
  public readonly kind = "github";
  public readonly displayName = "GitHub Issues";
  private readonly label: string;
  private readonly failedLabel: string;
  private readonly webhookSecret?: string;
  private readonly etags = new Map<string, string>();

  constructor(
    private readonly gitHost: GitHostAdapter | null,
    opts: GitHubIssuesOptions = {},
  ) {
    this.label = opts.label ?? "factory";
    this.failedLabel = opts.failedLabel ?? "factory-failed";
    this.webhookSecret = opts.webhookSecret;
  }

  async isConfigured(): Promise<boolean> {
    return this.gitHost !== null;
  }

  async verifyAndParseWebhook(req: RawWebhookRequest): Promise<SourceEvent[]> {
    if (!this.gitHost) return [{ kind: "ignore", reason: "github_not_configured" }];
    if (this.webhookSecret && !this.gitHost.verifyWebhook(req.rawBody, req.signatureHeader, this.webhookSecret)) {
      throw new Error("invalid GitHub webhook signature");
    }
    const payload = JSON.parse(req.rawBody) as {
      action?: string;
      label?: { name?: string };
      repository?: { full_name?: string };
      issue?: {
        number: number;
        title: string;
        body: string | null;
        html_url: string;
        labels: Array<{ name: string }>;
        user?: { login?: string };
        pull_request?: unknown;
      };
      comment?: {
        id: number;
        body: string;
        user?: { login?: string; type?: string };
        created_at: string;
      };
    };

    if (!payload.issue || payload.issue.pull_request || !payload.repository?.full_name) {
      return [{ kind: "ignore", reason: "not_an_issue_event" }];
    }
    const issueRepo = payload.repository.full_name;
    const externalId = `${issueRepo}#${payload.issue.number}`;

    if (req.event === "issues" && payload.action === "labeled" && payload.label?.name === this.label) {
      const overrides = parseLabelOverrides(
        payload.issue.labels.map((l) => l.name),
        issueRepo,
      );
      return [
        {
          kind: "ticket_ready",
          ticket: {
            source: "github",
            externalId,
            jobKey: `GH-${payload.issue.number}`,
            repo: overrides.repo,
            title: payload.issue.title,
            description: payload.issue.body ?? "",
            url: payload.issue.html_url,
            harnessOverride: overrides.harnessOverride,
            modelOverride: overrides.modelOverride,
            authorLogin: payload.issue.user?.login,
          },
        },
      ];
    }

    if (
      req.event === "issues" &&
      ((payload.action === "unlabeled" && payload.label?.name === this.label) ||
        payload.action === "closed")
    ) {
      return [
        {
          kind: "stopped",
          stopped: {
            source: "github",
            externalId,
            reason: payload.action === "closed" ? "issue closed on GitHub" : `${this.label} label removed`,
          },
        },
      ];
    }

    if (req.event === "issue_comment" && payload.action === "created" && payload.comment) {
      if (payload.comment.user?.type === "Bot" || payload.comment.body.includes(MARKER_PREFIX)) {
        return [{ kind: "ignore", reason: "bot_comment" }];
      }
      return [
        {
          kind: "reply",
          reply: {
            source: "github",
            externalId,
            replyId: String(payload.comment.id),
            author: payload.comment.user?.login ?? "unknown",
            text: payload.comment.body,
            createdAt: payload.comment.created_at,
          },
        },
      ];
    }

    return [{ kind: "ignore", reason: `ignored_${req.event}_${payload.action ?? ""}` }];
  }

  async pollReady(repos: readonly string[]): Promise<IncomingTicket[]> {
    if (!this.gitHost) return [];
    const results: IncomingTicket[] = [];
    for (const repo of repos) {
      const res = await this.gitHost.listIssuesWithLabel(repo, this.label, this.etags.get(repo));
      if (res.etag) this.etags.set(repo, res.etag);
      if (res.notModified) continue;
      for (const issue of res.issues) {
        const overrides = parseLabelOverrides(issue.labels, repo);
        results.push({
          source: "github",
          externalId: `${repo}#${issue.number}`,
          jobKey: `GH-${issue.number}`,
          repo: overrides.repo,
          title: issue.title,
          description: issue.body,
          url: issue.url,
          harnessOverride: overrides.harnessOverride,
          modelOverride: overrides.modelOverride,
          authorLogin: issue.authorLogin,
        });
      }
    }
    return results;
  }

  async pollReplies(tickets: readonly TrackedTicket[]): Promise<IncomingReply[]> {
    if (!this.gitHost) return [];
    const out: IncomingReply[] = [];
    for (const t of tickets) {
      const issueNum = t.issueNumber ?? Number(t.externalId.split("#")[1]);
      if (!Number.isInteger(issueNum)) continue;
      const issueRepo = t.externalId.split("#")[0] || t.repo;
      const comments = await this.gitHost.listIssueComments(issueRepo, issueNum, t.questionAskedAtIso);
      for (const c of comments) {
        if (c.authorType === "Bot" || c.body.includes(MARKER_PREFIX)) continue;
        out.push({
          source: "github",
          externalId: t.externalId,
          replyId: String(c.id),
          author: c.authorLogin,
          text: c.body,
          createdAt: c.createdAt,
        });
      }
    }
    return out;
  }

  async pollStopped(tickets: readonly TrackedTicket[]): Promise<StoppedTicket[]> {
    if (!this.gitHost) return [];
    const out: StoppedTicket[] = [];
    for (const t of tickets) {
      const issueNum = t.issueNumber ?? Number(t.externalId.split("#")[1]);
      if (!Number.isInteger(issueNum)) continue;
      const issueRepo = t.externalId.split("#")[0] || t.repo;
      const issue = await this.gitHost.getIssue(issueRepo, issueNum);
      if (!issue) continue;
      if (issue.state === "closed") {
        out.push({ source: "github", externalId: t.externalId, reason: "issue closed on GitHub" });
      } else if (!issue.labels.includes(this.label)) {
        out.push({ source: "github", externalId: t.externalId, reason: `${this.label} label removed` });
      }
    }
    return out;
  }

  private async postOnce(ticket: TicketRef, eventId: string, body: string): Promise<void> {
    if (!this.gitHost) return;
    const issueNum = ticket.issueNumber ?? Number(ticket.externalId.split("#")[1]);
    if (!Number.isInteger(issueNum)) return;
    const issueRepo = ticket.externalId.split("#")[0] || ticket.repo;
    const marker = markerFor(eventId);
    const existing = await this.gitHost.listIssueComments(issueRepo, issueNum);
    if (existing.some((c) => c.body.includes(marker))) return;
    await this.gitHost.postIssueComment(issueRepo, issueNum, `${body}\n\n${marker}`);
  }

  async announceClaim(ticket: TicketRef, jobUrl: string, eventId: string): Promise<void> {
    await this.postOnce(ticket, eventId, `Picked up by Software Factory. Follow progress: ${jobUrl}`);
  }

  async postQuestion(ticket: TicketRef, prompt: string, options: readonly string[], eventId: string): Promise<void> {
    const opts = options.length > 0 ? `\n\nOptions:\n${options.map((o) => `- ${o}`).join("\n")}` : "";
    await this.postOnce(ticket, eventId, `**Agent needs a decision:**\n\n${prompt}${opts}\n\nReply on this issue to continue.`);
  }

  async markDone(ticket: TicketRef, prUrl: string, eventId: string): Promise<void> {
    await this.postOnce(ticket, eventId, `Completed and merged via ${prUrl}.`);
    if (!this.gitHost) return;
    const issueNum = ticket.issueNumber ?? Number(ticket.externalId.split("#")[1]);
    const issueRepo = ticket.externalId.split("#")[0] || ticket.repo;
    if (Number.isInteger(issueNum)) await this.gitHost.closeIssue(issueRepo, issueNum);
  }

  async markFailed(ticket: TicketRef, reason: string, eventId: string): Promise<void> {
    await this.postOnce(ticket, eventId, `Job failed: ${reason}`);
    if (!this.gitHost) return;
    const issueNum = ticket.issueNumber ?? Number(ticket.externalId.split("#")[1]);
    const issueRepo = ticket.externalId.split("#")[0] || ticket.repo;
    if (Number.isInteger(issueNum)) await this.gitHost.addIssueLabel(issueRepo, issueNum, this.failedLabel);
  }
}
