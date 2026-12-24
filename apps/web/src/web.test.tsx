// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { rankPaletteItems } from "@/components/palette/rank";
import { KEYS } from "@/components/palette/shortcuts";
import { matchActiveNav, NAV } from "@/components/shell/nav";
import { InboxZero } from "@/components/inbox/inbox-zero";
import { HealthConsole } from "@/components/health/health-console";
import { SpendClient } from "@/components/spend/spend-client";
import { sanitizeUntrustedText } from "@/live/format";
import { BoardProvider } from "@/live/board-provider";
import { PaletteProvider } from "@/components/palette/palette-provider";
import { HomeClient, STARTERS } from "@/components/home/home-client";
import type { HealthPageData, SpendData } from "@/services";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "light", resolvedTheme: "light", setTheme: vi.fn() }),
}));

vi.mock("@/app/actions", () => ({
  createJobAction: vi.fn(async () => ({ ok: true, data: { jobId: "job_1", jobKey: "DASH-1" } })),
  rebuildBaseSnapshotAction: vi.fn(async () => ({ ok: true })),
}));

function wrapProviders(node: React.ReactNode) {
  return (
    <BoardProvider
      initialCards={[]}
      initialComputeUsdPerHour={0.15}
      initialSetupSteps={[]}
      operatorHandle="alice"
      proxyManaged={false}
    >
      <PaletteProvider initialSidebarCollapsed={false}>{node}</PaletteProvider>
    </BoardProvider>
  );
}

describe("@factory/web dashboard", () => {
  it("defines all 11 centralized shortcut contexts in KEYS", () => {
    expect(KEYS.map((g) => g.id)).toEqual([
      "anywhere",
      "palette",
      "home",
      "jobs",
      "inbox",
      "activity",
      "health",
      "builds",
      "spend",
      "review",
      "forms",
    ]);
  });

  it("ranks palette items and reorders matching group to top", () => {
    const ranked = rankPaletteItems(
      [
        { id: "j1", group: "Jobs", title: "Fix login bug", subtitle: "DASH-1" },
        { id: "g1", group: "Go to", title: "Health", subtitle: "/health" },
        { id: "a1", group: "Actions", title: "Switch to Dark mode" },
      ],
      "health",
    );
    expect(ranked[0]?.group).toBe("Go to");
    expect(ranked[0]?.items[0]?.item.id).toBe("g1");
  });

  it("matches longest active nav prefix and hides Setup fallback once done", () => {
    expect(NAV.map((g) => g.label)).toEqual(["Work", "Insight", "Configure"]);
    expect(matchActiveNav("/setup/encryption-key", true)).toBe("/settings");
    expect(matchActiveNav("/setup/encryption-key", false)).toBe("/setup");
    expect(matchActiveNav("/jobs/abc", true)).toBe("/jobs");
  });

  it("selects bracketed placeholder text when clicking a Home starter chip", () => {
    render(
      wrapProviders(
        <HomeClient
          repos={[{ fullName: "acme/demo", defaultHarness: "claude", defaultModel: null }]}
          connectedHarnesses={["claude"]}
          defaultHarness="claude"
          defaultModel={null}
        />,
      ),
    );
    const btn = screen.getByRole("button", { name: STARTERS[0]!.label });
    fireEvent.click(btn);
    const box = screen.getByLabelText("Job task prompt") as HTMLTextAreaElement;
    expect(box.value).toBe(STARTERS[0]!.template);
  });

  it("displays InboxZero scene cleanly", () => {
    render(<InboxZero celebrate />);
    expect(screen.getByText("All caught up")).toBeTruthy();
  });

  it("scrubs Spend SVG chart via keyboard arrows and shows unpriced badge", () => {
    const data: SpendData = {
      period: { choice: "7d", fromMs: 0, toMs: 7 * 86_400_000, bucket: "day" },
      computeUsdPerHour: 0.15,
      totalModelUsd: 1.25,
      totalComputeUsd: 0.35,
      totalTurns: 4,
      unpricedTurns: 1,
      series: [
        { bucketStartMs: 0, label: "2026-12-20", modelUsd: 0.5, computeUsd: 0.1, turns: 2 },
        { bucketStartMs: 86_400_000, label: "2026-12-21", modelUsd: 0.75, computeUsd: 0.25, turns: 2 },
      ],
      byHarness: [
        { label: "claude", turns: 4, unpricedTurns: 1, tokens: 1200, modelUsd: 1.25, computeHours: 2.3, computeUsd: 0.35, totalUsd: 1.6, spark: [0.6, 1.0] },
      ],
      byModel: [],
      byRepo: [],
    };
    render(wrapProviders(<SpendClient data={data} />));
    expect(screen.getByText("1 unpriced turn")).toBeTruthy();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText(/2026-12-20/)).toBeTruthy();
  });

  it("jumps directly between the 5 Health checks using keys 1-5", () => {
    const data: HealthPageData = {
      checks: {
        reconcile: { id: "reconcile", level: "ok", reasons: [] },
        sources: { id: "sources", level: "warn", reasons: ["GitHub App is not connected yet"] },
        harnesses: { id: "harnesses", level: "error", reasons: ["No coding harness is connected"] },
        sandboxes: { id: "sandboxes", level: "ok", reasons: [] },
        snapshots: { id: "snapshots", level: "warn", reasons: ["Base missing"] },
      },
      readings: {
        reconcileAtMs: Date.now(),
        pendingTasks: 0,
        failedSteps: [],
        sources: [{ kind: "github", configured: false, lastPollAtMs: null, lastDeliveryAtMs: null, deliveries24h: 0 }],
        teamsConfigured: false,
        connectedHarnesses: 0,
        activeSandboxes: 0,
        stoppedSandboxes: 0,
        maxConcurrentJobs: 4,
        lastSweepAtMs: Date.now(),
        diskFreePct: 70,
        minDiskFreePct: 15,
        dbSizeBytes: 2048,
        hatchetDashboardUrl: "http://localhost:8888",
        baseSnapshot: { status: "missing", consecutiveFailures: 0, lastError: null, updatedAtMs: null },
        warmSnapshots: [],
      },
      heartbeats: {},
      baseBars: [],
      warmBarsByRepo: {},
    };
    render(wrapProviders(<HealthConsole data={data} />));
    expect(screen.getByText("Open Hatchet UI ↗")).toBeTruthy();
    fireEvent.keyDown(window, { key: "3" });
    expect(screen.getByText("Connected harnesses: 0")).toBeTruthy();
  });

  it("marks untrusted ASCII control characters visibly", () => {
    expect(sanitizeUntrustedText("ok\u001b[31mred")).toBe("ok\\x1b[31mred");
  });
});
