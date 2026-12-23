"use client";

import { useEffect, useRef, useState } from "react";

export type FeedStatus = "live" | "reconnecting" | "offline";

export function useEventSource(
  url: string | null,
  events: Record<string, (data: string) => void>,
): FeedStatus {
  const [status, setStatus] = useState<FeedStatus>(url ? "reconnecting" : "offline");
  const handlersRef = useRef(events);
  handlersRef.current = events;

  useEffect(() => {
    if (!url || typeof EventSource === "undefined") {
      setStatus("offline");
      return;
    }
    let closed = false;
    let attempt = 0;
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      es = new EventSource(url);
      es.onopen = () => {
        attempt = 0;
        setStatus("live");
      };
      for (const eventName of Object.keys(handlersRef.current)) {
        es.addEventListener(eventName, (ev) => {
          const msg = ev as MessageEvent<string>;
          handlersRef.current[eventName]?.(msg.data);
        });
      }
      es.onerror = () => {
        es?.close();
        es = null;
        if (closed) return;
        attempt += 1;
        setStatus(attempt >= 4 ? "offline" : "reconnecting");
        const delay = Math.min(15_000, 500 * 2 ** Math.min(attempt, 5));
        retryTimer = setTimeout(connect, delay);
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      es?.close();
    };
  }, [url]);

  return status;
}
