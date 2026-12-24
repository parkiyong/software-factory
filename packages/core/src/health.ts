export type HealthLevel = "ok" | "warn" | "error";

export const HEALTH_SECTIONS = [
  "reconcile",
  "sources",
  "harnesses",
  "sandboxes",
  "snapshots",
] as const;
export type HealthSection = (typeof HEALTH_SECTIONS)[number];

export interface HealthReadings {
  reconcileAtMs: number | null;
  pendingTasks: number;
  failedSteps: readonly { step: string; errorClass: string; message: string; streak: number }[];
  sources: readonly {
    kind: string;
    configured: boolean;
    lastPollAtMs: number | null;
    lastDeliveryAtMs: number | null;
    deliveries24h: number;
  }[];
  teamsConfigured: boolean;
  connectedHarnesses: number;
  activeSandboxes: number;
  stoppedSandboxes: number;
  maxConcurrentJobs: number;
  lastSweepAtMs: number | null;
  diskFreePct: number | null;
  minDiskFreePct: number;
  dbSizeBytes: number;
  hatchetDashboardUrl?: string | null;
  baseSnapshot: {
    status: "missing" | "building" | "ready" | "failed";
    consecutiveFailures: number;
    lastError: string | null;
    updatedAtMs: number | null;
  };
  warmSnapshots: readonly {
    repo: string;
    status: "missing" | "building" | "ready" | "failed";
    lastError: string | null;
  }[];
}

export interface HealthCheckResult {
  id: HealthSection;
  level: HealthLevel;
  reasons: string[];
}

const STALE_WARN_MS = 3 * 60_000;
const STALE_ERROR_MS = 15 * 60_000;
const SWEEP_WARN_MS = 25 * 60_000;

function worst(a: HealthLevel, b: HealthLevel): HealthLevel {
  if (a === "error" || b === "error") return "error";
  if (a === "warn" || b === "warn") return "warn";
  return "ok";
}

export function healthOf(r: HealthReadings, nowMs: number): Record<HealthSection, HealthCheckResult> {
  // 1. Reconcile & Queue
  let reconcileLevel: HealthLevel = "ok";
  const reconcileReasons: string[] = [];
  if (r.reconcileAtMs === null) {
    reconcileLevel = "warn";
    reconcileReasons.push("Scheduler has not completed its first tick yet");
  } else {
    const age = nowMs - r.reconcileAtMs;
    if (age > STALE_ERROR_MS) {
      reconcileLevel = "error";
      reconcileReasons.push(`Last reconcile tick was ${Math.round(age / 60_000)}m ago`);
    } else if (age > STALE_WARN_MS) {
      reconcileLevel = "warn";
      reconcileReasons.push(`Last reconcile tick was ${Math.round(age / 60_000)}m ago`);
    }
  }
  for (const step of r.failedSteps) {
    if (step.streak >= 2) {
      reconcileLevel = worst(reconcileLevel, "error");
      reconcileReasons.push(`Step ${step.step} failed ${step.streak} times in a row (${step.errorClass})`);
    } else {
      reconcileLevel = worst(reconcileLevel, "warn");
      reconcileReasons.push(`Step ${step.step} failed on its last run (${step.errorClass})`);
    }
  }

  // 2. Sources & Chat
  let sourcesLevel: HealthLevel = "ok";
  const sourcesReasons: string[] = [];
  const github = r.sources.find((s) => s.kind === "github");
  if (!github?.configured) {
    sourcesLevel = "warn";
    sourcesReasons.push("GitHub App is not connected yet");
  } else if (github.lastPollAtMs !== null && nowMs - github.lastPollAtMs > STALE_ERROR_MS) {
    sourcesLevel = "warn";
    sourcesReasons.push(`GitHub Issues last polled ${Math.round((nowMs - github.lastPollAtMs) / 60_000)}m ago`);
  }

  // 3. Harnesses
  let harnessesLevel: HealthLevel = "ok";
  const harnessesReasons: string[] = [];
  if (r.connectedHarnesses === 0) {
    harnessesLevel = "error";
    harnessesReasons.push("No coding harness is connected — jobs cannot start");
  }

  // 4. Sandboxes & Disk
  let sandboxesLevel: HealthLevel = "ok";
  const sandboxesReasons: string[] = [];
  if (r.maxConcurrentJobs > 0) {
    if (r.activeSandboxes >= r.maxConcurrentJobs) {
      sandboxesLevel = worst(sandboxesLevel, "error");
      sandboxesReasons.push(`At concurrency limit (${r.activeSandboxes}/${r.maxConcurrentJobs})`);
    } else if (r.activeSandboxes / r.maxConcurrentJobs >= 0.8) {
      sandboxesLevel = worst(sandboxesLevel, "warn");
      sandboxesReasons.push(`Near concurrency limit (${r.activeSandboxes}/${r.maxConcurrentJobs})`);
    }
  }
  if (r.lastSweepAtMs !== null && nowMs - r.lastSweepAtMs > SWEEP_WARN_MS) {
    sandboxesLevel = worst(sandboxesLevel, "warn");
    sandboxesReasons.push(`Orphan sweep has not run for ${Math.round((nowMs - r.lastSweepAtMs) / 60_000)}m`);
  }
  if (r.diskFreePct !== null) {
    if (r.diskFreePct < r.minDiskFreePct) {
      sandboxesLevel = worst(sandboxesLevel, "error");
      sandboxesReasons.push(
        `Disk guard active: ${r.diskFreePct.toFixed(1)}% free (threshold ${r.minDiskFreePct}%)`,
      );
    } else if (r.diskFreePct < r.minDiskFreePct + 5) {
      sandboxesLevel = worst(sandboxesLevel, "warn");
      sandboxesReasons.push(`Host disk getting low: ${r.diskFreePct.toFixed(1)}% free`);
    }
  }

  // 5. Snapshots
  let snapshotsLevel: HealthLevel = "ok";
  const snapshotsReasons: string[] = [];
  if (r.baseSnapshot.status === "missing") {
    snapshotsLevel = worst(snapshotsLevel, "warn");
    snapshotsReasons.push("Base snapshot image has not been built yet");
  } else if (r.baseSnapshot.status === "building") {
    snapshotsLevel = worst(snapshotsLevel, "warn");
    snapshotsReasons.push("Base snapshot image is currently building");
  } else if (r.baseSnapshot.status === "failed") {
    snapshotsLevel = worst(
      snapshotsLevel,
      r.baseSnapshot.consecutiveFailures >= 3 ? "error" : "warn",
    );
    snapshotsReasons.push(
      `Base snapshot build failed (${r.baseSnapshot.consecutiveFailures} consecutive)`,
    );
  }
  for (const warm of r.warmSnapshots) {
    if (warm.status === "failed") {
      snapshotsLevel = worst(snapshotsLevel, "warn");
      snapshotsReasons.push(`Warm snapshot failed for ${warm.repo}`);
    }
  }

  return {
    reconcile: { id: "reconcile", level: reconcileLevel, reasons: reconcileReasons },
    sources: { id: "sources", level: sourcesLevel, reasons: sourcesReasons },
    harnesses: { id: "harnesses", level: harnessesLevel, reasons: harnessesReasons },
    sandboxes: { id: "sandboxes", level: sandboxesLevel, reasons: sandboxesReasons },
    snapshots: { id: "snapshots", level: snapshotsLevel, reasons: snapshotsReasons },
  };
}
