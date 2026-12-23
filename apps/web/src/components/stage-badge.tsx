import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  CircleDotIcon,
  CircleXIcon,
  GitPullRequestArrowIcon,
} from "lucide-react";
import type { Stage } from "@factory/core";
import { cn } from "@/lib/utils";

export const STAGE_META: Record<
  Stage,
  {
    label: string;
    colorVar: string;
    textClass: string;
    dotClass: string;
    Icon: typeof CircleDashedIcon;
  }
> = {
  queued: {
    label: "Queued",
    colorVar: "var(--stage-queued)",
    textClass: "text-muted-foreground",
    dotClass: "bg-muted-foreground/50",
    Icon: CircleDashedIcon,
  },
  triage: {
    label: "Triage",
    colorVar: "var(--stage-triage)",
    textClass: "text-sky-600 dark:text-sky-400",
    dotClass: "bg-sky-500 dark:bg-sky-400",
    Icon: CircleDotDashedIcon,
  },
  investigating: {
    label: "Investigating",
    colorVar: "var(--stage-investigating)",
    textClass: "text-violet-600 dark:text-violet-400",
    dotClass: "bg-violet-500 dark:bg-violet-400",
    Icon: CircleDotDashedIcon,
  },
  implementing: {
    label: "Implementing",
    colorVar: "var(--stage-implementing)",
    textClass: "text-teal-600 dark:text-teal-400",
    dotClass: "bg-teal-500 dark:bg-teal-400",
    Icon: CircleDotIcon,
  },
  verifying: {
    label: "Verifying",
    colorVar: "var(--stage-verifying)",
    textClass: "text-amber-600 dark:text-amber-400",
    dotClass: "bg-amber-500 dark:bg-amber-400",
    Icon: CircleDotIcon,
  },
  pr: {
    label: "PR · CI",
    colorVar: "var(--stage-pr)",
    textClass: "text-indigo-600 dark:text-indigo-400",
    dotClass: "bg-indigo-500 dark:bg-indigo-400",
    Icon: GitPullRequestArrowIcon,
  },
  waiting: {
    label: "Needs you",
    colorVar: "var(--stage-waiting)",
    textClass: "text-primary-text",
    dotClass: "bg-primary",
    Icon: CircleAlertIcon,
  },
  merged: {
    label: "Merged",
    colorVar: "var(--stage-merged)",
    textClass: "text-success-foreground",
    dotClass: "bg-success",
    Icon: CircleCheckIcon,
  },
  failed: {
    label: "Failed",
    colorVar: "var(--stage-failed)",
    textClass: "text-destructive-foreground",
    dotClass: "bg-destructive",
    Icon: CircleXIcon,
  },
};

export function StageDot({
  stage,
  muted,
  live,
  className,
}: {
  stage: Stage;
  muted?: boolean;
  live?: boolean;
  className?: string;
}) {
  const meta = STAGE_META[stage];
  return (
    <span className={cn("relative inline-flex h-2 w-2 shrink-0", className)}>
      {live && (
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-info opacity-70" />
      )}
      <span
        className={cn("relative inline-flex h-2 w-2 rounded-full", muted ? "bg-muted-foreground/50" : meta.dotClass)}
      />
    </span>
  );
}

export function StageBadge({
  stage,
  muted,
  live,
  className,
}: {
  stage: Stage;
  muted?: boolean;
  live?: boolean;
  className?: string;
}) {
  const meta = STAGE_META[stage];
  const Icon = meta.Icon;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2 py-0.5 text-[11px] font-medium whitespace-nowrap",
        muted ? "text-muted-foreground" : meta.textClass,
        className,
      )}
    >
      <Icon className={cn("h-3 w-3 shrink-0", live && "text-info-foreground")} />
      <span>{meta.label}</span>
    </span>
  );
}
