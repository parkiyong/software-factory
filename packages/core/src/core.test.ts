import { describe, expect, it } from "vitest";
import {
  computeWarmKey,
  decideMerge,
  decideRevive,
  decideStage,
  healthOf,
  inboxOf,
  JobId,
  nextJobStep,
  nextTurnStep,
  parseRecipeJson,
  RepoFullName,
  resolveHarness,
  SandboxId,
  TurnId,
  type BoardCard,
  type JobProgress,
} from "./index.js";

describe("@factory/core", () => {
  it("resolves harness precedence ticket > repo > workspace", () => {
    expect(
      resolveHarness([
        { from: "ticket", value: { harness: "opencode" } },
        { from: "repo", value: { harness: "antigravity", model: "gemini-2.5-pro" } },
        { from: "workspace", value: { harness: "claude", model: "claude-sonnet-4-6" } },
      ]),
    ).toEqual({ harness: "opencode", model: "gemini-2.5-pro" });
  });

  it("enforces stage transitions strictly", () => {
    expect(decideStage("queued", "implementing", "agent_report").kind).toBe("apply");
    expect(decideStage("implementing", "implementing", "agent_report").kind).toBe("noop");
    expect(decideStage("queued", "merged", "merged").kind).toBe("reject");
    expect(decideStage("failed", "queued", "stopped").kind).toBe("reject");
    expect(decideStage("failed", "queued", "retry").kind).toBe("apply");
  });

  it("computes deterministic warm keys", () => {
    const recipe = JSON.stringify({ install: ["npm ci"], checks: ["npm test"], warmKey: ["package-lock.json"] });
    const parsed = parseRecipeJson(recipe);
    expect(parsed.checks).toEqual(["npm test"]);
    const k1 = computeWarmKey("base-abc", recipe, { "package-lock.json": "h1", "a.txt": "h2" });
    const k2 = computeWarmKey("base-abc", recipe, { "a.txt": "h2", "package-lock.json": "h1" });
    const k3 = computeWarmKey("base-abc", recipe, { "package-lock.json": "changed", "a.txt": "h2" });
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
  });

  it("blocks auto-merge when any hard gate fails or job is taken over", () => {
    const baseChecks = {
      prOpen: true,
      headShaMatches: true,
      githubChecksGreen: true,
      recipeChecksPassed: true,
      mergeableClean: true,
      requiredReviewMet: true,
      takenOver: false,
      unpushedCommands: 0,
    };
    const good = { confident: true, riskLevel: "low" as const, summary: "All good", testsRan: ["npm test"] };
    expect(decideMerge("merge_when_confident", good, baseChecks).kind).toBe("merge");
    expect(decideMerge("trial", good, baseChecks).kind).toBe("wait_human");
    expect(decideMerge("merge_when_confident", good, { ...baseChecks, takenOver: true }).kind).toBe("wait_human");
    expect(decideMerge("merge_when_confident", good, { ...baseChecks, githubChecksGreen: false }).kind).toBe("wait_checks");
    expect(decideMerge("merge_when_confident", { ...good, riskLevel: "high" }, baseChecks).kind).toBe("wait_human");
  });

  it("progresses turn and revival steps cleanly", () => {
    const turnId = TurnId.parse("t1");
    expect(
      nextTurnStep(
        {
          turnId,
          kind: "initial",
          sandboxId: null,
          sandboxReady: false,
          driverInstalled: false,
          inputWritten: false,
          driverStarted: false,
          lastSeq: 0,
          startedAtMs: null,
          stopRequested: false,
          interruptRequested: false,
          steerPending: false,
          endedOutcome: null,
          recordedFinished: false,
        },
        1000,
      ),
    ).toEqual({ kind: "ensure_sandbox" });

    expect(
      nextTurnStep(
        {
          turnId,
          kind: "initial",
          sandboxId: SandboxId.parse("sb-1"),
          sandboxReady: true,
          driverInstalled: true,
          inputWritten: true,
          driverStarted: true,
          lastSeq: 12,
          startedAtMs: 0,
          stopRequested: false,
          interruptRequested: false,
          steerPending: false,
          endedOutcome: null,
          recordedFinished: false,
        },
        5_000,
      ),
    ).toEqual({ kind: "follow_log", afterSeq: 12 });

    expect(decideRevive({ turnStatus: "running", runStatus: "failed", revivals: 1 })).toEqual({
      kind: "revive",
      generation: 2,
    });
    expect(decideRevive({ turnStatus: "running", runStatus: "failed", revivals: 4 }).kind).toBe("fail");
  });

  it("suspends running sandbox while waiting for human input", () => {
    const progress: JobProgress = {
      jobId: JobId.parse("j1"),
      stage: "waiting",
      attempt: 1,
      stopRequested: false,
      takenOver: false,
      activeTurn: null,
      pendingAnswer: false,
      pendingSteer: false,
      pendingHandbackTurn: false,
      retryRequested: false,
      prRequestedForTurn: null,
      prOpenedForTurn: null,
      prNumber: null,
      prHeadSha: null,
      prState: "none",
      checksStartedForSha: null,
      checksFinishedForSha: null,
      ciStatus: "unknown",
      hasConflict: false,
      reviewRequestedChanges: false,
      ciFixAttempts: 0,
      maxCiFixAttempts: 3,
      autonomy: "merge_when_confident",
      assessment: null,
      mergeChecks: {
        prOpen: false,
        headShaMatches: false,
        githubChecksGreen: false,
        recipeChecksPassed: false,
        mergeableClean: false,
        requiredReviewMet: true,
        takenOver: false,
        unpushedCommands: 0,
      },
      sandboxId: SandboxId.parse("sb-1"),
      sandboxState: "running",
      failedAtMs: null,
      postMergeWatch: "none",
      claimAnnounced: true,
      doneAnnounced: false,
      failureAnnounced: false,
    };
    expect(nextJobStep(progress, 1000)).toEqual({ kind: "suspend_sandbox", sandboxId: SandboxId.parse("sb-1") });
  });

  it("derives inbox priority and skips dismissed/aged failures", () => {
    const now = 10_000_000_000;
    const base: BoardCard = {
      id: JobId.parse("j1"),
      key: "JOB-1",
      title: "Fix bug",
      repo: RepoFullName.parse("acme/app"),
      source: "dashboard",
      sourceUrl: null,
      harness: "claude",
      model: null,
      stage: "waiting",
      stageCause: "question_asked",
      stageAtMs: now - 1000,
      claimedAtMs: now - 5000,
      finishedAtMs: null,
      live: false,
      ci: "none",
      prNumber: null,
      prUrl: null,
      checks: null,
      driver: null,
      attention: { kind: "question", prompt: "Which API?", options: ["v1", "v2"] },
      dismissedItem: null,
      modelUsd: 0.12,
      tokens: 1200,
      awakeSeconds: 60,
      hasUnmeteredTurn: false,
      hasUnpricedTurn: false,
    };
    const revertCard: BoardCard = {
      ...base,
      id: JobId.parse("j2"),
      key: "JOB-2",
      stage: "failed",
      attention: { kind: "revert_failed", prNumber: 9, reason: "Conflict reverting" },
    };
    const oldFail: BoardCard = {
      ...base,
      id: JobId.parse("j3"),
      stage: "failed",
      stageAtMs: now - 10 * 24 * 60 * 60 * 1000,
      attention: { kind: "failed", reason: "Old failure", stopped: false },
    };
    const items = inboxOf([base, revertCard, oldFail], now);
    expect(items.map((i) => i.jobKey)).toEqual(["JOB-2", "JOB-1"]);
  });

  it("evaluates health sections including disk guard and zero harnesses", () => {
    const now = 1_000_000;
    const result = healthOf(
      {
        reconcileAtMs: now - 10_000,
        pendingTasks: 0,
        failedSteps: [],
        sources: [{ kind: "github", configured: true, lastPollAtMs: now - 10_000, lastDeliveryAtMs: null, deliveries24h: 0 }],
        teamsConfigured: false,
        connectedHarnesses: 0,
        activeSandboxes: 2,
        stoppedSandboxes: 1,
        maxConcurrentJobs: 4,
        lastSweepAtMs: now - 10_000,
        diskFreePct: 10,
        minDiskFreePct: 15,
        sqliteSizeBytes: 4096,
        walSizeBytes: 1024,
        baseSnapshot: { status: "ready", consecutiveFailures: 0, lastError: null, updatedAtMs: now - 10_000 },
        warmSnapshots: [],
      },
      now,
    );
    expect(result.reconcile.level).toBe("ok");
    expect(result.harnesses.level).toBe("error");
    expect(result.sandboxes.level).toBe("error");
    expect(result.snapshots.level).toBe("ok");
  });
});
