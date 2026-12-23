"use client";

import { useState } from "react";
import type { StoredEvent } from "@factory/events";
import { useEventSource, type FeedStatus } from "./use-event-source";

export function useJobFeed(
  jobId: string,
  initialEvents: StoredEvent[],
  initialSeq: number,
): { events: StoredEvent[]; status: FeedStatus } {
  const [events, setEvents] = useState<StoredEvent[]>(initialEvents);
  const status = useEventSource(`/api/jobs/${encodeURIComponent(jobId)}/stream?after=${initialSeq}`, {
    events: (raw) => {
      try {
        const parsed = JSON.parse(raw) as { events: StoredEvent[] };
        if (!Array.isArray(parsed.events) || parsed.events.length === 0) return;
        setEvents((prev) => {
          const seen = new Set(prev.map((e) => e.seq));
          const merged = [...prev];
          for (const ev of parsed.events) {
            if (!seen.has(ev.seq)) {
              seen.add(ev.seq);
              merged.push(ev);
            }
          }
          merged.sort((a, b) => a.seq - b.seq);
          return merged;
        });
      } catch {
        // ignore malformed frame
      }
    },
  });
  return { events, status };
}
