"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Page } from "@/components/shell/page";
import { cn } from "@/lib/utils";

const SECTIONS = [
  { label: "General", href: "/settings" },
  { label: "Harnesses", href: "/settings/harnesses" },
  { label: "Integrations", href: "/settings/integrations" },
  { label: "Operator", href: "/settings/operator" },
];

export function SettingsShell({ title, children }: { title: string; children: ReactNode }) {
  const pathname = usePathname();
  return (
    <Page title={title} width="5xl">
      <div className="grid gap-6 md:grid-cols-[180px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="flex gap-1 md:flex-col">
          {SECTIONS.map((s) => {
            const active = pathname === s.href;
            return (
              <Link
                key={s.href}
                href={s.href}
                className={cn(
                  "focus-ring rounded-md px-3 py-1.5 text-[13px] transition-colors",
                  active
                    ? "bg-accent font-medium text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                {s.label}
              </Link>
            );
          })}
        </nav>
        <div className="min-w-0">{children}</div>
      </div>
    </Page>
  );
}
