"use client";

import Link from "next/link";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { HEALTH_SECTIONS, type HealthSection } from "@factory/core";
import { rebuildBaseSnapshotAction } from "@/app/actions";
import { Page } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { KbdHint } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { formatBytes, formatDurationMs, formatRelativeAge, isTypingTarget } from "@/live/format";
import { useNow } from "@/live/use-now";
import type { HealthPageData, SnapshotBuildBar } from "@/services";

const LABELS: Record<HealthSection, string> = {
  reconcile: "Workflows & Engine",
  sources: "Sources & Chat",
  harnesses: "Harnesses",
  sandboxes: "Sandboxes & Disk",
  snapshots: "Snapshots",
};

export function HealthConsole({ data }: { data: HealthPageData }) {
  const now = useNow();
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [busy, setBusy] = useState(false);

  const selectedKey = HEALTH_SECTIONS[selectedIdx] ?? "reconcile";
  const selected = data.checks[selectedKey];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (e.key >= "1" && e.key <= "5") {
        e.preventDefault();
        setSelectedIdx(Number(e.key) - 1);
      } else if (e.key.toLowerCase() === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((i) => Math.min(HEALTH_SECTIONS.length - 1, i + 1));
      } else if (e.key.toLowerCase() === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const r = data.readings;

  return (
    <Page
      title="Health"
      width="6xl"
      hints={
        <div className="flex items-center gap-3">
          <KbdHint keys={["1–5"]} label="jump check" />
          <KbdHint keys={["J", "K"]} label="move" />
          <KbdHint keys={["←", "→"]} label="inspect builds" />
        </div>
      }
    >
      <div className="@container space-y-6">
        <div className="grid gap-4 @4xl:grid-cols-[minmax(0,1fr)_380px]">
          <div
            role="listbox"
            aria-label="System health checks"
            className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card"
          >
            {HEALTH_SECTIONS.map((key, idx) => {
              const check = data.checks[key];
              const isSelected = idx === selectedIdx;
              const dotClass =
                check.level === "error"
                  ? "bg-destructive animate-pulse"
                  : check.level === "warn"
                    ? "bg-warning animate-pulse"
                    : "bg-success";
              return (
                <button
                  key={key}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => setSelectedIdx(idx)}
                  className={cn(
                    "focus-ring relative flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-accent/50",
                    isSelected && "bg-accent/60",
                  )}
                >
                  {isSelected && <span className="absolute inset-y-0 left-0 w-0.5 bg-primary" />}
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-xs text-muted-foreground">{idx + 1}</span>
                    <span className={cn("h-2 w-2 rounded-full", dotClass)} />
                    <div>
                      <div className="text-[13px] font-medium text-foreground">{LABELS[key]}</div>
                      <div className="text-xs text-muted-foreground">
                        {check.reasons[0] ?? "Healthy"}
                      </div>
                    </div>
                  </div>
                  <Badge
                    variant={
                      check.level === "error"
                        ? "destructive"
                        : check.level === "warn"
                          ? "warning"
                          : "success"
                    }
                  >
                    {check.level}
                  </Badge>
                </button>
              );
            })}
          </div>

          <Card>
            <CardHeader>
              <CardTitle>{LABELS[selectedKey]}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              {selected.reasons.length > 0 ? (
                <ul className="space-y-1 text-foreground">
                  {selected.reasons.map((reason) => (
                    <li key={reason}>• {reason}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground">All monitored readings look healthy.</p>
              )}

              <div className="space-y-1.5 border-t border-border pt-3 text-muted-foreground tabular-nums">
                {selectedKey === "reconcile" && (
                  <>
                    <div>Last tick: {r.reconcileAtMs ? formatRelativeAge(r.reconcileAtMs, now) : "never"}</div>
                    <div>Pending/running tasks: {r.pendingTasks}</div>
                    <div>PostgreSQL DB: {formatBytes(r.dbSizeBytes)}</div>
                    {r.hatchetDashboardUrl && (
                      <a
                        href={r.hatchetDashboardUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-2 inline-block text-primary-text hover:underline"
                      >
                        Open Hatchet UI ↗
                      </a>
                    )}
                  </>
                )}
                {selectedKey === "sources" && (
                  <>
                    <div>GitHub App: {r.sources[0]?.configured ? "connected" : "not configured"}</div>
                    <div>24h deliveries: {r.sources[0]?.deliveries24h ?? 0}</div>
                    <div>Microsoft Teams: {r.teamsConfigured ? "enabled" : "optional / disabled"}</div>
                    <Link href="/settings/integrations" className="mt-2 inline-block text-primary-text hover:underline">
                      Open Integrations →
                    </Link>
                  </>
                )}
                {selectedKey === "harnesses" && (
                  <>
                    <div>Connected harnesses: {r.connectedHarnesses}</div>
                    <Link href="/settings/harnesses" className="mt-2 inline-block text-primary-text hover:underline">
                      Manage Harnesses →
                    </Link>
                  </>
                )}
                {selectedKey === "sandboxes" && (
                  <>
                    <div>Active: {r.activeSandboxes} / {r.maxConcurrentJobs}</div>
                    <div>Suspended: {r.stoppedSandboxes}</div>
                    <div>Disk free: {r.diskFreePct !== null ? `${r.diskFreePct.toFixed(1)}%` : "unknown"} (guard {r.minDiskFreePct}%)</div>
                    <div>Last sweep: {r.lastSweepAtMs ? formatRelativeAge(r.lastSweepAtMs, now) : "never"}</div>
                  </>
                )}
                {selectedKey === "snapshots" && (
                  <>
                    <div>Base status: {r.baseSnapshot.status}</div>
                    {r.baseSnapshot.lastError && <div className="text-destructive-foreground">{r.baseSnapshot.lastError}</div>}
                    <Button
                      size="sm"
                      variant="secondary"
                      className="mt-2"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        await rebuildBaseSnapshotAction();
                        setBusy(false);
                      }}
                    >
                      <RefreshCwIcon className="h-3.5 w-3.5" />
                      <span>Build base again</span>
                    </Button>
                  </>
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Snapshot history (last 90 builds)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <BuildBars label="Base image" bars={data.baseBars} />
            {Object.entries(data.warmBarsByRepo).map(([repo, bars]) => (
              <BuildBars key={repo} label={repo} bars={bars} />
            ))}
          </CardContent>
        </Card>
      </div>
    </Page>
  );
}

function BuildBars({ label, bars }: { label: string; bars: SnapshotBuildBar[] }) {
  const [idx, setIdx] = useState<number | null>(null);
  const active = idx !== null ? bars[idx] ?? null : null;

  return (
    <div
      tabIndex={0}
      onKeyDown={(e) => {
        if (bars.length === 0) return;
        if (e.key === "ArrowRight") {
          e.preventDefault();
          setIdx((i) => (i === null ? 0 : Math.min(bars.length - 1, i + 1)));
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          setIdx((i) => (i === null ? bars.length - 1 : Math.max(0, i - 1)));
        } else if (e.key === "Home") {
          e.preventDefault();
          setIdx(0);
        } else if (e.key === "End") {
          e.preventDefault();
          setIdx(bars.length - 1);
        } else if (e.key === "Escape") {
          setIdx(null);
        }
      }}
      className="focus-ring space-y-1.5 rounded-md border border-border p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-mono font-medium">{label}</span>
        <span className="text-muted-foreground tabular-nums">
          {active
            ? `${active.status} · ${formatDurationMs(active.durationMs)} · ${active.label}`
            : `${bars.length} recorded`}
        </span>
      </div>
      <div className="flex h-6 items-end gap-0.5">
        {bars.length === 0 ? (
          <span className="text-[11px] text-muted-foreground">No builds yet.</span>
        ) : (
          bars.map((bar, i) => (
            <button
              key={bar.id}
              type="button"
              aria-label={`${label} build ${bar.status}`}
              onMouseEnter={() => setIdx(i)}
              onClick={() => setIdx(i)}
              className={cn(
                "h-full w-1.5 rounded-xs transition-opacity",
                bar.status === "failed"
                  ? "bg-destructive"
                  : bar.status === "building"
                    ? "bg-info animate-pulse"
                    : "bg-success",
                idx !== null && idx !== i && "opacity-40",
              )}
            />
          ))
        )}
      </div>
    </div>
  );
}
