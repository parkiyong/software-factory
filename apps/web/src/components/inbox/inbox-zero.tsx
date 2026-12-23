"use client";

import { motion } from "motion/react";

export function InboxZero({ celebrate = false }: { celebrate?: boolean }) {
  return (
    <div className="flex flex-col items-center justify-center py-8 text-center">
      <svg
        width={400}
        height={240}
        viewBox="0 0 400 240"
        className="w-full max-w-[400px]"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="iz-sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--scene-sky-top)" />
            <stop offset="100%" stopColor="var(--scene-sky-low)" />
          </linearGradient>
        </defs>

        {/* Window sky */}
        <rect x="70" y="24" width="260" height="140" rx="12" fill="url(#iz-sky)" stroke="var(--border)" strokeWidth="2" />
        <line x1="200" y1="24" x2="200" y2="164" stroke="var(--border)" strokeWidth="2" />
        <line x1="70" y1="94" x2="330" y2="94" stroke="var(--border)" strokeWidth="2" />

        {/* Sun */}
        <circle cx="285" cy="60" r="18" fill="var(--scene-sun)" opacity="0.85" />

        {/* Clouds */}
        <motion.g
          animate={{ x: [0, 12, 0] }}
          transition={{ duration: 10, repeat: Infinity, ease: "easeInOut" }}
        >
          <rect x="108" y="48" width="54" height="16" rx="8" fill="white" opacity="0.85" />
          <circle cx="126" cy="48" r="10" fill="white" opacity="0.85" />
          <circle cx="144" cy="50" r="8" fill="white" opacity="0.85" />
        </motion.g>

        {/* Paper plane celebration */}
        {celebrate && (
          <motion.path
            d="M0 0 L28 8 L6 14 L12 22 Z"
            fill="var(--scene-hue)"
            initial={{ x: 160, y: 150, scale: 0.6, opacity: 1, rotate: -15 }}
            animate={{ x: 325, y: 42, scale: 1.05, opacity: 0, rotate: -28 }}
            transition={{ duration: 1.6, ease: "easeOut" }}
          />
        )}

        {/* Desk */}
        <rect x="28" y="164" width="344" height="12" rx="4" fill="var(--card)" stroke="var(--border)" strokeWidth="1.5" />
        <rect x="44" y="176" width="312" height="44" rx="2" fill="var(--muted)" />

        {/* Potted plant */}
        <rect x="86" y="138" width="28" height="26" rx="4" fill="var(--scene-pot)" />
        <path d="M100 138 C90 120, 82 114, 96 106 C100 120, 100 126, 100 138 Z" fill="var(--scene-leaf)" />
        <path d="M100 138 C112 120, 120 112, 106 104 C102 118, 100 126, 100 138 Z" fill="var(--scene-leaf)" opacity="0.85" />

        {/* Coffee mug */}
        <rect x="284" y="142" width="22" height="22" rx="3" fill="var(--card)" stroke="var(--border)" strokeWidth="1.5" />
        <path d="M306 148 h5 a5 5 0 0 1 0 10 h-5" fill="none" stroke="var(--border)" strokeWidth="2" />

        {/* Empty inbox tray */}
        <path d="M160 148 L240 148 L248 164 L152 164 Z" fill="var(--card)" stroke="var(--border)" strokeWidth="1.5" />

        {/* Sparkles */}
        <motion.circle
          cx="188"
          cy="118"
          r="2.5"
          fill="var(--primary)"
          animate={{ opacity: [0.3, 1, 0.3] }}
          transition={{ duration: 2.6, repeat: Infinity }}
        />
        <motion.circle
          cx="228"
          cy="128"
          r="2"
          fill="var(--info)"
          animate={{ opacity: [0.2, 0.9, 0.2] }}
          transition={{ duration: 3.1, repeat: Infinity }}
        />
      </svg>

      <h2 className="mt-2 text-base font-medium text-foreground">All caught up</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        No jobs need a decision right now. Autonomous runs continue in the background.
      </p>
    </div>
  );
}
