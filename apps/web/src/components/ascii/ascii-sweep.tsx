"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

const WIDTH = 14;
const BLOCK = 4;

export function AsciiSweep({ className, label = "Working" }: { className?: string; label?: string }) {
  const [pos, setPos] = useState(0);

  useEffect(() => {
    if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    const id = setInterval(() => {
      setPos((p) => (p + 1) % (WIDTH + BLOCK));
    }, 90);
    return () => clearInterval(id);
  }, []);

  const cells = Array.from({ length: WIDTH }, (_, i) => {
    const active = i >= pos - BLOCK && i < pos;
    return active ? "▓" : "░";
  }).join("");

  return (
    <span
      role="status"
      aria-label={label}
      className={cn("ascii-glyphs inline-block text-xs text-info-foreground select-none", className)}
    >
      [{cells}]
    </span>
  );
}
