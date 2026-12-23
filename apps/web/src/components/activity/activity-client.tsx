"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { StoredEvent } from "@factory/events";
import { Page } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { KbdHint } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { formatRelativeAge, isTypingTarget } from "@/live/format";
import { useEventSource } from "@/live/use-event-source";
import { useNow } from "@/live/use-now";

function targetHref(ev: StoredEvent): string {
  if (ev.stream.startsWith("job:")) return `/jobs/${encodeURIComponent(ev.stream.slice(4))}`;
  if (ev.stream.startsWith("attempt:")) {
    const id = ev.stream.slice(8).split("#")[0];
    if (id) return `/jobs/${encodeURIComponent(id)}`;
  }
  if (ev.stream.startsWith("repo:")) return `/repos?open=${encodeURIComponent(ev.stream.slice(5))}`;
  if (ev.type === "harness.connected" || ev.type === "harness.disconnected") return "/settings/harnesses";
  if (ev.type === "settings.changed") return "/settings";
  return "/";
}

export function ActivityClient({ initial }: { initial: StoredEvent[] }) {
  const router = useRouter();
  const now = useNow();
  const [items, setItems] = useState<StoredEvent[]>(initial);
  const [selectedIdx, setSelectedIdx] = useState(0);

  useEventSource("/api/activity/stream", {
    activity: (raw) => {
      try {
        const parsed = JSON.parse(raw) as { items: StoredEvent[] };
        if (Array.isArray(parsed.items)) setItems(parsed.items);
      } catch {
        // ignore
      }
    },
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || items.length === 0) return;
      const k = e.key.toLowerCase();
      if (k === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((i) => Math.min(items.length - 1, i + 1));
      } else if (k === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter" && items[selectedIdx]) {
        e.preventDefault();
        router.push(targetHref(items[selectedIdx]));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, router, selectedIdx]);

  return (
    <Page
      title="Activity"
      width="5xl"
      trail={<span className="tabular-nums">{items.length} events</span>}
      hints={
        <div className="flex items-center gap-3">
          <KbdHint keys={["J", "K"]} label="move" />
          <KbdHint keys={["Enter"]} label="open" />
        </div>
      }
    >
      {items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border py-12 text-center text-xs text-muted-foreground">
          No workspace activity recorded yet.
        </p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {items.map((ev, i) => {
            const p = ev.payload as Record<string, unknown>;
            const summary =
              (typeof p.summary === "string" && p.summary) ||
              (typeof p.title === "string" && p.title) ||
              (typeof p.action === "string" && `${String(p.repo ?? "")} ${p.action}`) ||
              (typeof p.reason === "string" && p.reason) ||
              (typeof p.message === "string" && p.message) ||
              (typeof p.answer === "string" && p.answer) ||
              (typeof p.harness === "string" && `${p.harness} ${String(p.status ?? "")}`) ||
              ev.stream;
            return (
              <li key={ev.seq}>
                <button
                  type="button"
                  onClick={() => router.push(targetHref(ev))}
                  onMouseEnter={() => setSelectedIdx(i)}
                  className={cn(
                    "focus-ring flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-xs transition-colors hover:bg-accent/50",
                    i === selectedIdx && "bg-accent/70",
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Badge variant="outline" className="font-mono text-[10px]">{ev.type}</Badge>
                    <span className="truncate text-foreground">{summary}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-3 text-muted-foreground">
                    <span>{ev.actor?.replace(/^operator:/, "") ?? "factory"}</span>
                    <span className="tabular-nums">{formatRelativeAge(ev.createdAtMs, now)}</span>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Page>
  );
}
