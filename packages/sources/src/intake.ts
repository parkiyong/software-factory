import crypto from "node:crypto";
import {
  branchNameOf,
  HarnessId,
  JobId,
  resolveHarness,
  type HarnessCandidate,
} from "@factory/core";
import {
  appendEvent,
  getRepo,
  isJobPruned,
  loadSettings,
  scheduleJobWake,
  type FactoryDb,
} from "@factory/db";
import type { IncomingTicket } from "./adapter.js";

export function deterministicJobId(source: string, externalId: string): JobId {
  const hash = crypto.createHash("sha256").update(`${source}:${externalId}`).digest("hex").slice(0, 12);
  return JobId.parse(`job_${hash}`);
}

export type ClaimResult =
  | { kind: "claimed"; jobId: JobId; jobKey: string; duplicate: boolean }
  | { kind: "refused"; reason: "job_pruned" };

export function claimJob(
  fdb: FactoryDb,
  ticket: IncomingTicket,
  actor: string,
): ClaimResult {
  if (isJobPruned(fdb, ticket.source, ticket.externalId)) {
    return { kind: "refused", reason: "job_pruned" };
  }

  const jobId = deterministicJobId(ticket.source, ticket.externalId);
  const settings = loadSettings(fdb);
  const repoRow = getRepo(fdb, ticket.repo);

  const candidates: HarnessCandidate[] = [
    {
      from: "ticket",
      value: {
        harness: ticket.harnessOverride,
        model: ticket.modelOverride,
      },
    },
    {
      from: "repo",
      value: repoRow
        ? {
            harness: repoRow.defaultHarness ?? undefined,
            model: repoRow.defaultModel ?? undefined,
          }
        : undefined,
    },
    {
      from: "workspace",
      value: {
        harness: settings.defaultHarness,
        model: settings.defaultModel ?? undefined,
      },
    },
  ];
  const chosen = resolveHarness(candidates);
  const branch = branchNameOf(ticket.jobKey, 1);

  const res = appendEvent(fdb, {
    stream: `job:${jobId}`,
    idempotencyKey: `claim:${ticket.source}:${ticket.externalId}`,
    type: "job.claimed",
    actor,
    payload: {
      jobId,
      jobKey: ticket.jobKey,
      source: ticket.source,
      externalId: ticket.externalId,
      sourceUrl: ticket.url,
      repo: ticket.repo,
      title: ticket.title.slice(0, 240),
      description: ticket.description.slice(0, 16_000),
      harness: chosen.harness,
      model: chosen.model,
      branch,
    },
  });

  if (!res.duplicate) {
    scheduleJobWake(fdb, jobId, Date.now(), "claimed");
  }

  return { kind: "claimed", jobId, jobKey: ticket.jobKey, duplicate: res.duplicate };
}

export function parseLabelOverrides(
  labels: readonly string[],
  defaultRepo: string,
): { repo: string; harnessOverride?: HarnessId; modelOverride?: string } {
  let repo = defaultRepo;
  let harnessOverride: HarnessId | undefined;
  let modelOverride: string | undefined;

  for (const label of labels) {
    if (label.startsWith("repo:")) {
      const candidate = label.slice("repo:".length).trim();
      if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(candidate)) repo = candidate;
    } else if (label.startsWith("harness:")) {
      const parsed = HarnessId.safeParse(label.slice("harness:".length).trim().toLowerCase());
      if (parsed.success) harnessOverride = parsed.data;
    } else if (label.startsWith("model:")) {
      const candidate = label.slice("model:".length).trim();
      if (candidate) modelOverride = candidate;
    }
  }
  return { repo, harnessOverride, modelOverride };
}
