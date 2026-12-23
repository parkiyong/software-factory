"use client";

import { motion } from "motion/react";

export function GooOrb({ active = false }: { active?: boolean }) {
  const dur = active ? 2.2 : 6.5;
  return (
    <svg
      width={48}
      height={48}
      viewBox="0 0 64 64"
      aria-hidden="true"
      className="shrink-0 overflow-visible"
    >
      <defs>
        <filter id="factory-goo">
          <feGaussianBlur in="SourceGraphic" stdDeviation="4" result="blur" />
          <feColorMatrix
            in="blur"
            mode="matrix"
            values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7"
            result="goo"
          />
          <feBlend in="SourceGraphic" in2="goo" />
        </filter>
      </defs>
      <g filter="url(#factory-goo)">
        <motion.circle
          cx="32"
          cy="32"
          r="14"
          fill="var(--info)"
          animate={{ cx: [30, 35, 30], cy: [31, 34, 31] }}
          transition={{ duration: dur, repeat: Infinity, ease: "easeInOut" }}
        />
        <motion.circle
          cx="32"
          cy="32"
          r="11"
          fill="var(--success)"
          animate={{ cx: [36, 28, 36], cy: [35, 29, 35] }}
          transition={{ duration: dur * 0.85, repeat: Infinity, ease: "easeInOut" }}
        />
        <motion.circle
          cx="32"
          cy="32"
          r="7"
          fill="var(--info)"
          opacity="0.85"
          animate={{ cx: [27, 37, 27], cy: [36, 27, 36] }}
          transition={{ duration: dur * 1.15, repeat: Infinity, ease: "easeInOut" }}
        />
      </g>
    </svg>
  );
}
