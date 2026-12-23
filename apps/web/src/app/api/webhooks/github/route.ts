import { NextResponse } from "next/server";
import { appendEvent, openSealed, scheduleJobWake } from "@factory/db";
import { verifyGithubWebhookSignature } from "@factory/git-host";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const s = getServices();
  const rawBody = await request.text();
  const event = request.headers.get("x-github-event") ?? "unknown";
  const deliveryId = request.headers.get("x-github-delivery") ?? `wh-${Date.now()}`;
  const signature = request.headers.get("x-hub-signature-256") ?? "";

  const appRow = s.fdb.sqlite
    .prepare("SELECT sealed_secrets FROM github_app WHERE id = 'default'")
    .get() as { sealed_secrets: string } | undefined;

  let secret = process.env.GITHUB_WEBHOOK_SECRET ?? "";
  if (appRow) {
    try {
      const parsed = JSON.parse(openSealed(s.keyRing, "github_app:default", appRow.sealed_secrets)) as {
        webhookSecret?: string;
      };
      if (parsed.webhookSecret) secret = parsed.webhookSecret;
    } catch {
      // ignore decrypt error
    }
  }

  if (secret && !verifyGithubWebhookSignature(rawBody, signature, secret)) {
    return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  }

  appendEvent(s.fdb, {
    stream: "workspace",
    idempotencyKey: `gh-wh:${deliveryId}`,
    type: "delivery.recorded",
    actor: "source:github",
    payload: { source: "github", deliveryId, event, accepted: true },
  });

  if (event === "issues" || event === "issue_comment") {
    await s.queue.start("pollSources", { triggeredBy: deliveryId }, `poll:gh:${deliveryId}`);
  } else if (event === "pull_request" || event === "check_run" || event === "check_suite" || event === "pull_request_review") {
    try {
      const body = JSON.parse(rawBody) as { pull_request?: { number?: number }; repository?: { full_name?: string } };
      const prNum = body.pull_request?.number;
      const repo = body.repository?.full_name;
      if (prNum && repo) {
        const job = s.fdb.sqlite
          .prepare("SELECT id FROM jobs WHERE repo = ? AND pr_number = ? LIMIT 1")
          .get(repo, prNum) as { id: string } | undefined;
        if (job) {
          scheduleJobWake(s.fdb, job.id, Date.now(), `github:${event}`);
          await s.queue.start("advanceJob", { jobId: job.id }, `adv:${job.id}:wh:${deliveryId}`);
        }
      }
    } catch {
      // ignore malformed payload
    }
  }

  return NextResponse.json({ ok: true, deliveryId });
}
