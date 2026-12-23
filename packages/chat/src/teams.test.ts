import { describe, expect, it, vi } from "vitest";
import { TeamsChatAdapter } from "./teams/adapter.js";
import { buildTeamsAdaptiveCard } from "./teams/cards.js";

describe("@factory/chat (Microsoft Teams)", () => {
  it("builds Adaptive Card v1.5 with deep links and optional interactive buttons", () => {
    const card = buildTeamsAdaptiveCard(
      {
        jobId: "j1",
        jobKey: "GH-7",
        title: "Add health endpoint",
        repo: "acme/app",
        kind: "question",
        summary: "Use JSON or text?",
        options: ["JSON", "Plain text"],
        jobUrl: "http://factory.internal:3000/jobs/j1",
        inboxUrl: "http://factory.internal:3000/inbox",
      },
      { interactive: true },
    );
    const content = card.attachments[0]!.content as { version: string; actions: Array<{ type: string; title: string }> };
    expect(content.version).toBe("1.5");
    expect(content.actions.some((a) => a.type === "Action.OpenUrl" && a.title === "Open Job")).toBe(true);
    expect(content.actions.some((a) => a.type === "Action.Execute" && a.title === "JSON")).toBe(true);
  });

  it("sends outbound Workflows webhook notifications and parses Bot actions", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202 });
    const adapter = new TeamsChatAdapter(
      { mode: "outbound_webhook", webhookUrl: "https://teams.example/webhook" },
      { fetchFn: fetchMock as unknown as typeof fetch },
    );
    await adapter.notifyJobEvent({
      jobId: "j1",
      jobKey: "GH-7",
      title: "Add health",
      repo: "acme/app",
      kind: "claimed",
      summary: "Picked up",
      jobUrl: "http://factory.internal:3000/jobs/j1",
      inboxUrl: "http://factory.internal:3000/inbox",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const cmd = await adapter.handleIncomingAction(
      JSON.stringify({ type: "message", text: "/factory Fix signup bug", from: { name: "Alice" } }),
    );
    expect(cmd).toEqual({ kind: "new_job", task: "Fix signup bug", author: "Alice" });

    const answer = await adapter.handleIncomingAction(
      JSON.stringify({
        type: "invoke",
        from: { name: "Bob" },
        value: { action: { verb: "answer", data: { jobId: "j1", text: "JSON" } } },
      }),
    );
    expect(answer).toEqual({ kind: "answer", jobId: "j1", text: "JSON", author: "Bob" });
  });
});
