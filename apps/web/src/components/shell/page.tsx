"use client";

import Link from "next/link";
import { ChevronRightIcon, MenuIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { useBoard } from "@/live/board-provider";
import { usePalette } from "@/components/palette/palette-provider";

const WIDTH_CLASSES = {
  "2xl": "max-w-2xl",
  "3xl": "max-w-3xl",
  "5xl": "max-w-5xl",
  "6xl": "max-w-6xl",
  full: "max-w-none",
} as const;

export function Page({
  title,
  crumb,
  parent,
  trail,
  actions,
  hints,
  width = "6xl",
  center = false,
  bleed = false,
  children,
}: {
  title?: string;
  crumb?: string;
  parent?: { label: string; href: string };
  trail?: ReactNode;
  actions?: ReactNode;
  hints?: ReactNode;
  width?: keyof typeof WIDTH_CLASSES;
  center?: boolean;
  bleed?: boolean;
  children: ReactNode;
}) {
  const { feedStatus } = useBoard();
  const { toggleSidebar } = usePalette();

  const statusTone =
    feedStatus === "live"
      ? "bg-success"
      : feedStatus === "reconnecting"
        ? "bg-warning animate-pulse"
        : "bg-destructive";
  const statusLabel =
    feedStatus === "live" ? "Live" : feedStatus === "reconnecting" ? "Reconnecting…" : "Offline";

  return (
    <div className="flex min-h-dvh flex-1 flex-col bg-background">
      <header className="sticky top-0 z-20 flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border bg-background/95 px-4 backdrop-blur [@media(max-height:32rem)]:static">
        <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
          <MobileNavTrigger />
          {parent && (
            <>
              <Link
                href={parent.href}
                className="focus-ring rounded px-1 text-muted-foreground hover:text-foreground"
              >
                {parent.label}
              </Link>
              <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </>
          )}
          {title ? (
            <h1 className="truncate text-[14px] font-medium text-foreground">{title}</h1>
          ) : crumb ? (
            <span className="truncate font-medium text-foreground">{crumb}</span>
          ) : null}
          {trail && <div className="ml-2 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">{trail}</div>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </header>

      <main
        id="content"
        className={cn(
          "flex flex-1 flex-col",
          bleed ? "min-h-0" : "px-4 py-6 sm:px-6",
          center && "justify-center",
        )}
      >
        {bleed ? (
          children
        ) : (
          <div className={cn("mx-auto w-full", WIDTH_CLASSES[width])}>{children}</div>
        )}
      </main>

      <footer className="sticky bottom-0 z-10 flex h-10 shrink-0 items-center justify-between gap-3 border-t border-border bg-background/95 px-4 text-[11px] text-muted-foreground backdrop-blur [@media(max-height:32rem)]:static">
        <div className="flex min-w-0 items-center gap-3 overflow-hidden whitespace-nowrap">
          {hints ?? <span className="truncate">Press ? for keyboard shortcuts</span>}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <span className="inline-flex items-center gap-1.5" role="status" aria-live="polite">
            <span className={cn("h-1.5 w-1.5 rounded-full", statusTone)} />
            <span>{statusLabel}</span>
          </span>
          <button
            type="button"
            onClick={toggleSidebar}
            className="focus-ring hidden items-center gap-1 rounded px-1 hover:text-foreground md:inline-flex"
          >
            <Kbd>[</Kbd>
            <span>sidebar</span>
          </button>
          <span className="hidden opacity-75 sm:inline">Self-hosted · Docker</span>
        </div>
      </footer>
    </div>
  );
}

function MobileNavTrigger() {
  return (
    <button
      type="button"
      aria-label="Open navigation"
      onClick={() => window.dispatchEvent(new CustomEvent("factory:open-mobile-nav"))}
      className="focus-ring inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground md:hidden"
    >
      <MenuIcon className="h-4 w-4" />
    </button>
  );
}
