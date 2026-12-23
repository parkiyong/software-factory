import { NextResponse } from "next/server";
import { TeamsChatAdapter } from "@factory/chat";
import { branchNameOf } from "@factory/core";
import { appendEvent, scheduleJobWake } from "@factory/db";
import { getServices, loadTeamsConfig } from "@/services";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const cfg = loadTeamsConfig();
  if (!cfg) {
    return NextResponse.json({ error: "teams_not_configured" }, { status: 404 });
  }
  const s = getServices();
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
    appendEvent(s.fdb, {
      stream: `job:${action.jobId}`,
      idempotencyKey: key,
      type: "answer.submitted",
      actor,
      payload: { text: action.text, via: "teams" },
    });
    scheduleJobWake(s.fdb, action.jobId, Date.now(), "teams_answer");
    await s.queue.start("advanceJob", { jobId: action.jobId }, `adv:${action.jobId}:${key}`);
  } else if (action.kind === "merge") {
    appendEvent(s.fdb, {
      stream: `job:${action.jobId}`,
      idempotencyKey: key,
      type: "steer.requested",
      actor,
      payload: { text: "Approved for merge via Microsoft Teams.", reviewComments: [] },
    });
    scheduleJobWake(s.fdb, action.jobId, Date.now(), "teams_merge");
    await s.queue.start("advanceJob", { jobId: action.jobId }, `adv:${action.jobId}:${key}`);
  } else if (action.kind === "request_changes") {
    appendEvent(s.fdb, {
      stream: `job:${action.jobId}`,
      idempotencyKey: key,
      type: "steer.requested",
      actor,
      payload: { text: action.text, reviewComments: [] },
    });
    scheduleJobWake(s.fdb, action.jobId, Date.now(), "teams_review");
    await s.queue.start("advanceJob", { jobId: action.jobId }, `adv:${action.jobId}:${key}`);
  } else if (action.kind === "retry") {
    const job = s.fdb.sqlite
      .prepare("SELECT key, active_attempt FROM jobs WHERE id = ?")
      .get(action.jobId) as { key: string; active_attempt: number } | undefined;
    if (job) {
      const nextAttempt = job.active_attempt + 1;
      appendEvent(s.fdb, {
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
      scheduleJobWake(s.fdb, action.jobId, Date.now(), "teams_retry");
      await s.queue.start("advanceJob", { jobId: action.jobId }, `adv:${action.jobId}:retry:${nextAttempt}`);
    }
  }

  return NextResponse.json({ ok: true });
}
