"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { LayoutListIcon, Columns3Icon, Maximize2Icon, PlusIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { STAGE_ORDER, type Stage } from "@factory/core";
import { BoardCard } from "@/components/board-card";
import { Page } from "@/components/shell/page";
import { STAGE_META, StageBadge } from "@/components/stage-badge";
import { Button } from "@/components/ui/button";
import { EmptyPane, SegmentedControl } from "@/components/ui/controls";
import { KbdHint } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { useBoard } from "@/live/board-provider";
import { formatRelativeAge, formatUsd, isTypingTarget } from "@/live/format";
import { useNow } from "@/live/use-now";
import type { JobDetailData } from "@/services";
import { JobDetail } from "./job-detail";

export function JobsWorkspace({ initialView }: { initialView: "list" | "board" }) {
  const router = useRouter();
  const params = useSearchParams();
  const { cards, computeUsdPerHour, operatorHandle } = useBoard();
  const now = useNow();

  const [view, setView] = useState<"list" | "board">(
    params.get("view") === "board" ? "board" : params.get("view") === "list" ? "list" : initialView,
  );
  const [repoFilter, setRepoFilter] = useState("");
  const [harnessFilter, setHarnessFilter] = useState("");
  const [stageFilter, setStageFilter] = useState("");
  const [showEmpty, setShowEmpty] = useState(false);
  const [openJobId, setOpenJobId] = useState<string | null>(params.get("job"));
  const [panelDetail, setPanelDetail] = useState<JobDetailData | null>(null);
  const [selectedIdx, setSelectedIdx] = useState(0);

  const setPersistedView = (next: "list" | "board") => {
    setView(next);
    document.cookie = `jobs_view=${next}; path=/; max-age=31536000; samesite=lax`;
    const url = new URL(window.location.href);
    url.searchParams.set("view", next);
    window.history.replaceState(null, "", url.toString());
  };

  const repos = useMemo(() => [...new Set(cards.map((c) => c.repo))].sort(), [cards]);
  const harnesses = useMemo(() => [...new Set(cards.map((c) => c.harness))].sort(), [cards]);

  const filtered = useMemo(
    () =>
      cards.filter(
        (c) =>
          (!repoFilter || c.repo === repoFilter) &&
          (!harnessFilter || c.harness === harnessFilter) &&
          (!stageFilter || c.stage === stageFilter),
      ),
    [cards, harnessFilter, repoFilter, stageFilter],
  );

  const activeFilters = [repoFilter, harnessFilter, stageFilter].filter(Boolean).length;

  const openPanel = (id: string | null) => {
    setOpenJobId(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("job", id);
    else url.searchParams.delete("job");
    window.history.replaceState(null, "", url.toString());
  };

  useEffect(() => {
    if (!openJobId) return;
    const t = setTimeout(() => {
      void fetch(`/api/jobs/${encodeURIComponent(openJobId)}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: JobDetailData | null) => {
          if (d) setPanelDetail(d);
        })
        .catch(() => {});
    }, 80);
    return () => clearTimeout(t);
  }, [openJobId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      const k = e.key.toLowerCase();
      if ((k === "j" || e.key === "ArrowDown") && filtered.length > 0) {
        e.preventDefault();
        setSelectedIdx((i) => Math.min(filtered.length - 1, i + 1));
      } else if ((k === "k" || e.key === "ArrowUp") && filtered.length > 0) {
        e.preventDefault();
        setSelectedIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter" && filtered[selectedIdx]) {
        e.preventDefault();
        openPanel(filtered[selectedIdx].id);
      } else if (e.key === "Escape" && openJobId) {
        e.preventDefault();
        openPanel(null);
      } else if (k === "f" && (openJobId || filtered[selectedIdx])) {
        e.preventDefault();
        const id = openJobId ?? filtered[selectedIdx]?.id;
        if (id) router.push(`/jobs/${encodeURIComponent(id)}`);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filtered, openJobId, router, selectedIdx]);

  const columns = useMemo(() => {
    return STAGE_ORDER.map((stage) => ({
      stage,
      items: filtered.filter((c) => c.stage === stage),
    }));
  }, [filtered]);

  const visibleCols = showEmpty ? columns : columns.filter((c) => c.items.length > 0);
  const hiddenCount = columns.length - visibleCols.length;

  return (
    <Page
      title="Jobs"
      bleed
      trail={
        activeFilters > 0 ? (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px]">{activeFilters} filtered</span>
        ) : (
          <span className="tabular-nums">{filtered.length} total</span>
        )
      }
      actions={
        <div className="flex items-center gap-2">
          <SegmentedControl
            ariaLabel="Jobs view"
            value={view}
            onChange={setPersistedView}
            options={[
              { value: "list", label: <><LayoutListIcon className="h-3.5 w-3.5" />List</> },
              { value: "board", label: <><Columns3Icon className="h-3.5 w-3.5" />Board</> },
            ]}
          />
          <Link
            href="/"
            className="focus-ring inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:opacity-90"
          >
            <PlusIcon className="h-3.5 w-3.5" />
            <span>New job</span>
          </Link>
        </div>
      }
      hints={
        <div className="flex items-center gap-3">
          <KbdHint keys={["J", "K"]} label="move" />
          <KbdHint keys={["Enter"]} label="open panel" />
          <KbdHint keys={["F"]} label="full screen" />
          <KbdHint keys={["Esc"]} label="close" />
        </div>
      }
    >
      <div className="flex flex-1 flex-col min-h-0">
        {/* Compact Filter Bar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-xs">
          <select
            aria-label="Filter by repository"
            value={repoFilter}
            onChange={(e) => setRepoFilter(e.target.value)}
            className="focus-ring h-7 rounded-md border border-border bg-card px-2 font-mono text-xs"
          >
            <option value="">All repos</option>
            {repos.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
          <select
            aria-label="Filter by harness"
            value={harnessFilter}
            onChange={(e) => setHarnessFilter(e.target.value)}
            className="focus-ring h-7 rounded-md border border-border bg-card px-2 text-xs"
          >
            <option value="">All harnesses</option>
            {harnesses.map((h) => (
              <option key={h} value={h}>{h}</option>
            ))}
          </select>
          <select
            aria-label="Filter by stage"
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value)}
            className="focus-ring h-7 rounded-md border border-border bg-card px-2 text-xs"
          >
            <option value="">All stages</option>
            {STAGE_ORDER.map((s) => (
              <option key={s} value={s}>{STAGE_META[s].label}</option>
            ))}
          </select>
          {activeFilters > 0 && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setRepoFilter("");
                setHarnessFilter("");
                setStageFilter("");
              }}
            >
              Clear filters
            </Button>
          )}
        </div>

        <div className="flex flex-1 min-h-0 overflow-hidden">
          <div className={cn("flex-1 overflow-auto", view === "list" ? "p-4" : "")}>
            {filtered.length === 0 ? (
              <div className="p-6">
                <EmptyPane
                  title="No jobs match"
                  description="Start a new task from Home or clear active filters."
                  action={
                    <Link
                      href="/"
                      className="focus-ring inline-flex h-8 items-center rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground"
                    >
                      New job
                    </Link>
                  }
                />
              </div>
            ) : view === "board" ? (
              <div className="flex h-full min-h-[60dvh] divide-x divide-border overflow-x-auto">
                {visibleCols.map(({ stage, items }) => (
                  <section key={stage} className="flex w-72 shrink-0 flex-col bg-background">
                    <div className="flex items-center justify-between border-b border-border px-3 py-2 text-xs">
                      <StageBadge stage={stage as Stage} />
                      <span className="font-mono text-muted-foreground tabular-nums">{items.length}</span>
                    </div>
                    <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
                      {items.map((card) => (
                        <BoardCard
                          key={card.id}
                          card={card}
                          selected={openJobId === card.id}
                          nowMs={now}
                          computeUsdPerHour={computeUsdPerHour}
                          onClick={() => openPanel(card.id)}
                        />
                      ))}
                    </div>
                  </section>
                ))}
                {hiddenCount > 0 && (
                  <div className="flex w-44 shrink-0 items-start p-3">
                    <Button variant="ghost" size="sm" onClick={() => setShowEmpty(true)}>
                      {hiddenCount} empty stages
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                {visibleCols.map(({ stage, items }) => {
                  const allStopped = stage === "failed" && items.every((c) => c.stageCause === "stopped");
                  return (
                    <section key={stage} className="overflow-hidden rounded-lg border border-border bg-card">
                      <div className="flex items-center justify-between border-b border-border bg-muted/30 px-3 py-2 text-xs">
                        <StageBadge stage={stage as Stage} muted={allStopped} />
                        <span className="font-mono text-muted-foreground tabular-nums">{items.length}</span>
                      </div>
                      <ul className="divide-y divide-border">
                        {items.map((c) => {
                          const flatIdx = filtered.findIndex((x) => x.id === c.id);
                          const selected = openJobId === c.id || flatIdx === selectedIdx;
                          return (
                            <li key={c.id}>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedIdx(flatIdx);
                                  openPanel(c.id);
                                }}
                                className={cn(
                                  "focus-ring flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-xs hover:bg-accent/50",
                                  selected && "bg-accent/70",
                                )}
                              >
                                <span className="flex min-w-0 items-center gap-2.5">
                                  <span className="shrink-0 font-mono text-muted-foreground">{c.key}</span>
                                  <span className="truncate font-medium text-foreground">{c.title}</span>
                                  <span className="hidden truncate font-mono text-muted-foreground sm:inline">{c.repo}</span>
                                </span>
                                <span className="flex shrink-0 items-center gap-3 text-muted-foreground tabular-nums">
                                  <span className="hidden md:inline">{c.harness}</span>
                                  <span className="font-mono">{formatUsd(c.modelUsd ?? 0)}</span>
                                  <span>{formatRelativeAge(c.stageAtMs, now)}</span>
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  );
                })}
              </div>
            )}
          </div>

          {/* Docked Split Side Panel */}
          {openJobId && (
            <aside className="hidden w-[520px] max-w-[50vw] shrink-0 flex-col border-l border-border bg-background lg:flex">
              <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3 text-xs">
                <span className="truncate font-medium">{panelDetail?.title ?? "Loading job…"}</span>
                <div className="flex items-center gap-1">
                  <Link
                    href={`/jobs/${encodeURIComponent(openJobId)}`}
                    aria-label="Open full screen"
                    className="focus-ring rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <Maximize2Icon className="h-3.5 w-3.5" />
                  </Link>
                  <button
                    type="button"
                    aria-label="Close panel"
                    onClick={() => openPanel(null)}
                    className="focus-ring rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <XIcon className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-y-auto p-4">
                {panelDetail && (
                  <JobDetail
                    initial={panelDetail}
                    computeUsdPerHour={computeUsdPerHour}
                    operatorHandle={operatorHandle}
                    titled={false}
                  />
                )}
              </div>
            </aside>
          )}
        </div>
      </div>
    </Page>
  );
}
