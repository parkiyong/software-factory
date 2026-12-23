import { createTempDatabase } from "@factory/testing";
import { describe, expect, it } from "vitest";
import { claimJob, parseLabelOverrides } from "./intake.js";

describe("@factory/sources", () => {
  it("parses repo, harness, and model label overrides", () => {
    expect(
      parseLabelOverrides(["factory", "repo:org/other", "harness:antigravity", "model:gemini-2.5-pro"], "org/default"),
    ).toEqual({
      repo: "org/other",
      harnessOverride: "antigravity",
      modelOverride: "gemini-2.5-pro",
    });
  });

  it("claims jobs idempotently and refuses pruned jobs", () => {
    const tmp = createTempDatabase("factory-src-test-");
    try {
      const r1 = claimJob(
        tmp.fdb,
        {
          source: "github",
          externalId: "org/app#42",
          jobKey: "GH-42",
          repo: "org/app",
          title: "Fix tests",
          description: "Details",
          url: "https://github.com/org/app/issues/42",
          harnessOverride: "opencode",
        },
        "source:github:alice",
      );
      expect(r1.kind).toBe("claimed");
      if (r1.kind !== "claimed") return;
      expect(r1.duplicate).toBe(false);

      const r2 = claimJob(
        tmp.fdb,
        {
          source: "github",
          externalId: "org/app#42",
          jobKey: "GH-42",
          repo: "org/app",
          title: "Fix tests",
          description: "Details",
          url: "https://github.com/org/app/issues/42",
        },
        "source:github:alice",
      );
      expect(r2).toEqual({ kind: "claimed", jobId: r1.jobId, jobKey: "GH-42", duplicate: true });

      tmp.fdb.sqlite
        .prepare(
          `INSERT INTO pruned_jobs (id, source, external_id, repo, title, harness, stage, attempts, claimed_at_ms, pruned_at_ms)
           VALUES ('job_old', 'github', 'org/app#99', 'org/app', 'Old', 'claude', 'merged', 1, 1, 2)`,
        )
        .run();

      const refused = claimJob(
        tmp.fdb,
        {
          source: "github",
          externalId: "org/app#99",
          jobKey: "GH-99",
          repo: "org/app",
          title: "Old",
          description: "",
          url: null,
        },
        "source:github:alice",
      );
      expect(refused).toEqual({ kind: "refused", reason: "job_pruned" });
    } finally {
      tmp.cleanup();
    }
  });
});
