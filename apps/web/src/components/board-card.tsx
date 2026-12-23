"use client";

import { motion } from "motion/react";
import { CheckCircle2Icon, GitPullRequestIcon, HandIcon, XCircleIcon } from "lucide-react";
import { computeUsd, type BoardCard as BoardCardData } from "@factory/core";
import { cn } from "@/lib/utils";
import { formatRelativeAge, formatUsd } from "@/live/format";
import { StageDot } from "./stage-badge";

const ARRIVAL_MS = 2400;

export function BoardCard({
  card,
  selected,
  nowMs,
  computeUsdPerHour,
  onClick,
}: {
  card: BoardCardData;
  selected?: boolean;
  nowMs: number;
  computeUsdPerHour: number;
  onClick?: () => void;
}) {
  const recentArrival = nowMs - card.stageAtMs < ARRIVAL_MS;
  const totalUsd = (card.modelUsd ?? 0) + computeUsd(card.awakeSeconds, computeUsdPerHour);
  const stoppedOnly = card.stage === "failed" && card.stageCause === "stopped";

  return (
    <motion.button
      layoutId={card.id}
      type="button"
      onClick={onClick}
      transition={{ type: "spring", stiffness: 500, damping: 40 }}
      className={cn(
        "focus-ring group flex w-full flex-col gap-2 rounded-lg border bg-card p-3 text-left transition-colors hover:bg-accent/50",
        selected
          ? "border-primary/60 ring-1 ring-primary/40"
          : card.stage === "waiting"
            ? "border-primary/40"
            : recentArrival
              ? "border-info/50 bg-info/5"
              : "border-border",
      )}
    >
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <StageDot stage={card.stage} muted={stoppedOnly} live={card.live} />
          <span className="truncate font-mono">{card.key}</span>
          <span className="truncate opacity-70">{card.repo}</span>
        </span>
        <span className="shrink-0 tabular-nums">{formatRelativeAge(card.stageAtMs, nowMs)}</span>
      </div>

      <p className="line-clamp-2 text-[13px] font-medium leading-snug text-foreground">
        {card.title}
      </p>

      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {card.driver && (
          <span className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning/10 px-1.5 py-0.5 font-medium text-warning-foreground">
            <HandIcon className="h-3 w-3" />
            Taken over by {card.driver.by.replace(/^operator:/, "")}
          </span>
        )}
        {card.checks && card.checks.total > 0 && (
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 tabular-nums",
              card.checks.status === "passed"
                ? "border-success/30 bg-success/10 text-success-foreground"
                : card.checks.status === "failed"
                  ? "border-destructive/30 bg-destructive/10 text-destructive-foreground"
                  : "border-border text-muted-foreground",
            )}
          >
            {card.checks.status === "failed" ? (
              <XCircleIcon className="h-3 w-3" />
            ) : (
              <CheckCircle2Icon className="h-3 w-3" />
            )}
            {card.checks.passed}/{card.checks.total}
          </span>
        )}
        {card.prNumber !== null && (
          <span className="inline-flex items-center gap-1 rounded-full border border-border px-1.5 py-0.5 font-mono text-muted-foreground">
            <GitPullRequestIcon className="h-3 w-3" />#{card.prNumber}
          </span>
        )}
        <span className="ml-auto font-mono text-muted-foreground tabular-nums">
          {formatUsd(totalUsd)}
        </span>
      </div>
    </motion.button>
  );
}
