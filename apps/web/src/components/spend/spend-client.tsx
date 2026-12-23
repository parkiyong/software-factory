"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ArrowUpDownIcon } from "lucide-react";
import { RollingNumber } from "@/components/rolling-number";
import { Page } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SegmentedControl } from "@/components/ui/controls";
import { KbdHint } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { formatTokens, formatUsd, isTypingTarget } from "@/live/format";
import type { SpendData, SpendRow } from "@/services";

function catmullRomPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0]!.x} ${points[0]!.y}`;
  let d = `M ${points[0]!.x} ${points[0]!.y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = points[Math.min(points.length - 1, i + 2)]!;
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

const CHART_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
];

export function SpendClient({ data }: { data: SpendData }) {
  const router = useRouter();
  const [splitBy, setSplitBy] = useState<"harness" | "model" | "repo">("harness");
  const [metric, setMetric] = useState<"spend" | "turns">("spend");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const series = data.series;
  const maxVal = useMemo(() => {
    const vals = series.map((pt) => (metric === "spend" ? pt.modelUsd + pt.computeUsd : pt.turns));
    return Math.max(metric === "spend" ? 0.01 : 1, ...vals);
  }, [metric, series]);

  const width = 640;
  const height = 168;
  const padX = 8;
  const padY = 12;

  const pointsModel = useMemo(
    () =>
      series.map((pt, i) => ({
        x: padX + (series.length > 1 ? (i / (series.length - 1)) * (width - padX * 2) : (width - padX * 2) / 2),
        y: height - padY - ((metric === "spend" ? pt.modelUsd : pt.turns) / maxVal) * (height - padY * 2),
      })),
    [maxVal, metric, series],
  );
  const pointsCompute = useMemo(
    () =>
      series.map((pt, i) => ({
        x: padX + (series.length > 1 ? (i / (series.length - 1)) * (width - padX * 2) : (width - padX * 2) / 2),
        y: height - padY - (pt.computeUsd / maxVal) * (height - padY * 2),
      })),
    [maxVal, series],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || series.length === 0) return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        setHoverIdx((i) => (i === null ? 0 : Math.min(series.length - 1, i + 1)));
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setHoverIdx((i) => (i === null ? series.length - 1 : Math.max(0, i - 1)));
      } else if (e.key === "Home") {
        e.preventDefault();
        setHoverIdx(0);
      } else if (e.key === "End") {
        e.preventDefault();
        setHoverIdx(series.length - 1);
      } else if (e.key === "Escape") {
        setHoverIdx(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [series.length]);

  const splitRows =
    splitBy === "harness" ? data.byHarness : splitBy === "model" ? data.byModel : data.byRepo;
  const totalUsd = data.totalModelUsd + data.totalComputeUsd;
  const activeBucket = hoverIdx !== null ? series[hoverIdx] ?? null : null;

  return (
    <Page
      title="Spend"
      width="6xl"
      trail={
        <span className="tabular-nums">
          {data.period.choice.toUpperCase()} UTC · ${data.computeUsdPerHour.toFixed(2)}/hr compute
        </span>
      }
      actions={
        <SegmentedControl
          ariaLabel="Spend period"
          value={data.period.choice}
          onChange={(p) => router.push(`/spend?period=${p}`)}
          options={[
            { value: "24h", label: "24h" },
            { value: "7d", label: "7d" },
            { value: "30d", label: "30d" },
            { value: "90d", label: "90d" },
          ]}
        />
      }
      hints={
        <div className="flex items-center gap-3">
          <KbdHint keys={["←", "→"]} label="scrub chart" />
          <KbdHint keys={["Home", "End"]} label="bounds" />
          <KbdHint keys={["Esc"]} label="clear" />
        </div>
      }
    >
      <div className="space-y-6">
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle>Total spend</CardTitle>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <RollingNumber
                    value={totalUsd}
                    format={formatUsd}
                    className="font-mono text-2xl font-semibold tabular-nums"
                  />
                  {data.unpricedTurns > 0 && (
                    <Badge variant="warning">
                      {data.unpricedTurns} unpriced turn{data.unpricedTurns === 1 ? "" : "s"}
                    </Badge>
                  )}
                </div>
              </div>
              <SegmentedControl
                ariaLabel="Split dimension"
                value={splitBy}
                onChange={setSplitBy}
                options={[
                  { value: "harness", label: "Harness" },
                  { value: "model", label: "Model" },
                  { value: "repo", label: "Repo" },
                ]}
              />
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
                <span>Model: {formatUsd(data.totalModelUsd)}</span>
                <span>Compute est.: {formatUsd(data.totalComputeUsd)}</span>
                <span>{data.totalTurns} turns</span>
              </div>
              {splitRows.length === 0 ? (
                <p className="py-4 text-xs text-muted-foreground">No metered turns in this window.</p>
              ) : (
                <div className="space-y-2">
                  {splitRows.slice(0, 5).map((row, idx) => {
                    const pct = totalUsd > 0 ? (row.totalUsd / totalUsd) * 100 : 0;
                    return (
                      <div key={row.label} className="space-y-1 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-mono">{row.label}</span>
                          <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                            {formatUsd(row.totalUsd)} ({pct.toFixed(0)}%)
                          </span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(2, pct)}%`,
                              backgroundColor: CHART_COLORS[idx % CHART_COLORS.length],
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle>{metric === "spend" ? "Spend over time" : "Turns over time"}</CardTitle>
                <p className="mt-0.5 font-mono text-xs text-muted-foreground tabular-nums">
                  {activeBucket
                    ? `${activeBucket.label} · ${metric === "spend" ? `model ${formatUsd(activeBucket.modelUsd)} · compute ${formatUsd(activeBucket.computeUsd)}` : `${activeBucket.turns} turns`}`
                    : "Hover or use ←/→ to inspect buckets"}
                </p>
              </div>
              <SegmentedControl
                ariaLabel="Chart metric"
                value={metric}
                onChange={setMetric}
                options={[
                  { value: "spend", label: "Spend" },
                  { value: "turns", label: "Turns" },
                ]}
              />
            </CardHeader>
            <CardContent>
              <svg
                viewBox={`0 0 ${width} ${height}`}
                className="h-[168px] w-full select-none"
                role="img"
                aria-label="Spend and turn trend chart"
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
                  const idx = Math.round(relX * Math.max(0, series.length - 1));
                  setHoverIdx(Math.max(0, Math.min(series.length - 1, idx)));
                }}
                onMouseLeave={() => setHoverIdx(null)}
              >
                <line x1={padX} y1={height - padY} x2={width - padX} y2={height - padY} stroke="var(--border)" />
                <line x1={padX} y1={padY} x2={width - padX} y2={padY} stroke="var(--border)" strokeDasharray="3 3" />
                <path
                  d={catmullRomPath(pointsModel)}
                  fill="none"
                  stroke="var(--chart-1)"
                  strokeWidth="2"
                />
                {metric === "spend" && (
                  <path
                    d={catmullRomPath(pointsCompute)}
                    fill="none"
                    stroke="var(--chart-2)"
                    strokeWidth="2"
                    strokeDasharray="4 3"
                  />
                )}
                {hoverIdx !== null && pointsModel[hoverIdx] && (
                  <>
                    <line
                      x1={pointsModel[hoverIdx].x}
                      y1={padY}
                      x2={pointsModel[hoverIdx].x}
                      y2={height - padY}
                      stroke="var(--primary)"
                      strokeWidth="1"
                      strokeDasharray="2 2"
                    />
                    <circle
                      cx={pointsModel[hoverIdx].x}
                      cy={pointsModel[hoverIdx].y}
                      r="4"
                      fill="var(--chart-1)"
                    />
                  </>
                )}
              </svg>
            </CardContent>
          </Card>
        </div>

        <SpendTable title="By harness" rows={data.byHarness} />
        <SpendTable title="By model" rows={data.byModel} />
        <SpendTable title="By repository" rows={data.byRepo} />
      </div>
    </Page>
  );
}

function SpendTable({ title, rows }: { title: string; rows: SpendRow[] }) {
  const [sortBy, setSortBy] = useState<"totalUsd" | "turns" | "tokens">("totalUsd");
  const sorted = [...rows].sort((a, b) => b[sortBy] - a[sortBy]);

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle>{title}</CardTitle>
        <div className="flex items-center gap-1 text-[11px]">
          {(["totalUsd", "turns", "tokens"] as const).map((col) => (
            <button
              key={col}
              type="button"
              onClick={() => setSortBy(col)}
              className={cn(
                "focus-ring inline-flex items-center gap-1 rounded px-2 py-0.5",
                sortBy === col ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <ArrowUpDownIcon className="h-3 w-3" />
              {col === "totalUsd" ? "Total" : col === "turns" ? "Turns" : "Tokens"}
            </button>
          ))}
        </div>
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border text-muted-foreground">
              <tr>
                <th className="px-4 py-2 font-medium">Name</th>
                <th className="px-4 py-2 font-medium">Trend</th>
                <th className="px-4 py-2 text-right font-medium">Turns</th>
                <th className="px-4 py-2 text-right font-medium">Tokens</th>
                <th className="px-4 py-2 text-right font-medium">Model</th>
                <th className="px-4 py-2 text-right font-medium">Compute</th>
                <th className="px-4 py-2 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border tabular-nums">
              {sorted.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-muted-foreground">
                    No data in selected period.
                  </td>
                </tr>
              ) : (
                sorted.map((r) => {
                  const maxS = Math.max(0.001, ...r.spark);
                  return (
                    <tr key={r.label}>
                      <td className="px-4 py-2 font-mono">
                        {r.label}
                        {r.unpricedTurns > 0 && (
                          <span className="ml-2 text-[10px] text-warning-foreground">
                            ({r.unpricedTurns} unpriced)
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2">
                        <div className="flex h-4 items-end gap-0.5">
                          {r.spark.map((v, i) => (
                            <span
                              key={i}
                              className="w-1.5 rounded-t-xs bg-primary/60"
                              style={{ height: `${Math.max(12, (v / maxS) * 100)}%` }}
                            />
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-2 text-right">{r.turns}</td>
                      <td className="px-4 py-2 text-right font-mono">{formatTokens(r.tokens)}</td>
                      <td className="px-4 py-2 text-right font-mono">{formatUsd(r.modelUsd)}</td>
                      <td className="px-4 py-2 text-right font-mono">{formatUsd(r.computeUsd)}</td>
                      <td className="px-4 py-2 text-right font-mono font-medium">{formatUsd(r.totalUsd)}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
