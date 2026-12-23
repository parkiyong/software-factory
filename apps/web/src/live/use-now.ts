"use client";

import { useEffect, useState } from "react";

const listeners = new Set<(now: number) => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let latestNow = Date.now();

function subscribeNow(fn: (now: number) => void): () => void {
  listeners.add(fn);
  if (!timer) {
    timer = setInterval(() => {
      latestNow = Date.now();
      for (const l of listeners) l(latestNow);
    }, 1000);
  }
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function useNow(initialMs?: number): number {
  const [now, setNow] = useState<number>(initialMs ?? latestNow);
  useEffect(() => {
    setNow(Date.now());
    return subscribeNow(setNow);
  }, []);
  return now;
}
