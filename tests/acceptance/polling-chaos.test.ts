import { appendEvent } from "@factory/db";
import { claimJob, GitHubIssuesSourceAdapter } from "@factory/sources";
import { createTempDatabase, FakeGitHubAdapter } from "@factory/testing";
import { describe, expect, it } from "vitest";

describe("acceptance: polling and webhook chaos", () => {
  it("converges identically under pure polling, duplicate events, and out-of-order label removal", async () => {
    const tmpDb = await createTempDatabase();
    const gh = new FakeGitHubAdapter();
    const adapter = new GitHubIssuesSourceAdapter(gh);

    try {
      gh.issues.set("acme/demo#42", {
        number: 42,
        title: "Fix flaky retry",
        body: "Backoff jitter",
        state: "open",
        labels: ["factory"],
        url: "https://github.com/acme/demo/issues/42",
        authorLogin: "alice",
      });

      // Poll twice (simulating duplicate delivery with webhooks disabled).
      const poll1 = await adapter.pollReady(["acme/demo"]);
      const poll2 = await adapter.pollReady(["acme/demo"]);
      expect(poll1).toHaveLength(1);
      expect(poll2).toHaveLength(1);

      const c1 = await claimJob(tmpDb.fdb, poll1[0]!, "source:github");
      const c2 = await claimJob(tmpDb.fdb, poll2[0]!, "source:github");
      expect(c1.kind).toBe("claimed");
      expect(c2.kind).toBe("claimed");
      if (c1.kind !== "claimed" || c2.kind !== "claimed") return;
      expect(c1.jobId).toBe(c2.jobId);
      expect(c2.duplicate).toBe(true);

      // Duplicate webhook delivery records only once.
      const d1 = await appendEvent(tmpDb.fdb, {
        stream: "workspace",
        idempotencyKey: "gh-wh:dup-deliv-1",
        type: "delivery.recorded",
        actor: "source:github",
        payload: { source: "github", deliveryId: "dup-deliv-1", event: "issues", accepted: true },
      });
      const d2 = await appendEvent(tmpDb.fdb, {
        stream: "workspace",
        idempotencyKey: "gh-wh:dup-deliv-1",
        type: "delivery.recorded",
        actor: "source:github",
        payload: { source: "github", deliveryId: "dup-deliv-1", event: "issues", accepted: true },
      });
      expect(d1.duplicate).toBe(false);
      expect(d2.duplicate).toBe(true);

      // Remove label: polling reports stopped ticket cleanly.
      const issue = gh.issues.get("acme/demo#42")!;
      issue.labels = [];
      const poll3 = await adapter.pollReady(["acme/demo"]);
      expect(poll3).toHaveLength(0);
      const stopped = await adapter.pollStopped([
        { source: "github", externalId: "acme/demo#42", repo: "acme/demo", issueNumber: 42 },
      ]);
      expect(stopped).toHaveLength(1);
      expect(stopped[0]?.externalId).toBe("acme/demo#42");
    } finally {
      await tmpDb.cleanup();
    }
  });
});
