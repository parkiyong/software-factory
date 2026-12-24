import { NextResponse } from "next/server";
import { TeamsChatAdapter } from "@factory/chat";
import { branchNameOf } from "@factory/core";
import { appendEvent } from "@factory/db";
import { getServices, loadTeamsConfig } from "@/services";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const cfg = await loadTeamsConfig();
  if (!cfg) {
    return NextResponse.json({ error: "teams_not_configured" }, { status: 404 });
  }
  const s = await getServices();
  const adapter = new TeamsChatAdapter(cfg);
  const rawBody = await request.text();
  const action = await adapter.handleIncomingAction(rawBody);
  if (action.kind === "ignore") {
    return NextResponse.json({ ok: true, ignored: true });
  }

  if (action.kind === "new_job") {
    return NextResponse.json({ ok: true, noted: true });
  }

  const actor = `operator:${action.author.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
  const key = `teams:${action.kind}:${action.jobId}:${Date.now()}`;

  if (action.kind === "answer") {
    await appendEvent(s.fdb, {
      stream: `job:${action.jobId}`,
      idempotencyKey: key,
      type: "answer.submitted",
      actor,
      payload: { text: action.text, via: "teams" },
    });
    await s.workflows.signalJob(action.jobId, "answer");
  } else if (action.kind === "merge") {
    await appendEvent(s.fdb, {
      stream: `job:${action.jobId}`,
      idempotencyKey: key,
      type: "steer.requested",
      actor,
      payload: { text: "Approved for merge via Microsoft Teams.", reviewComments: [] },
    });
    await s.workflows.signalJob(action.jobId, "merge");
  } else if (action.kind === "request_changes") {
    await appendEvent(s.fdb, {
      stream: `job:${action.jobId}`,
      idempotencyKey: key,
      type: "steer.requested",
      actor,
      payload: { text: action.text, reviewComments: [] },
    });
    await s.workflows.signalJob(action.jobId, "steer");
  } else if (action.kind === "retry") {
    const job = await s.fdb.queryOne<{ key: string; active_attempt: number | string }>(
      "SELECT key, active_attempt FROM jobs WHERE id = $1",
      [action.jobId],
    );
    if (job) {
      const nextAttempt = Number(job.active_attempt) + 1;
      await appendEvent(s.fdb, {
        stream: `attempt:${action.jobId}#${nextAttempt}`,
        idempotencyKey: `retry-req:${action.jobId}:${nextAttempt}`,
        type: "attempt.opened",
        actor,
        payload: {
          jobId: action.jobId,
          attempt: nextAttempt,
          branch: branchNameOf(job.key, nextAttempt),
          note: "Retried via Microsoft Teams",
        },
      });
      await s.workflows.signalJob(action.jobId, "retry");
    }
  }

  return NextResponse.json({ ok: true });
}
