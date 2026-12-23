"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import { motion } from "motion/react";
import {
  CpuIcon,
  MoonIcon,
  PanelLeftIcon,
  SearchIcon,
  SunIcon,
  UserIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { setupRemaining } from "@factory/core";
import { usePalette } from "@/components/palette/palette-provider";
import { Kbd } from "@/components/ui/kbd";
import { Sheet } from "@/components/ui/overlays";
import { cn } from "@/lib/utils";
import { useBoard } from "@/live/board-provider";
import { matchActiveNav, NAV } from "./nav";

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { inbox, setupSteps, operatorHandle, proxyManaged } = useBoard();
  const { openPalette, toggleSidebar, sidebarCollapsed } = usePalette();
  const { resolvedTheme, setTheme } = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dismissedSetupKey, setDismissedSetupKey] = useState<string | null>(null);

  useEffect(() => {
    const onOpen = () => setMobileOpen(true);
    window.addEventListener("factory:open-mobile-nav", onOpen);
    return () => window.removeEventListener("factory:open-mobile-nav", onOpen);
  }, []);

  useEffect(() => {
    try {
      setDismissedSetupKey(window.localStorage.getItem("factory_setup_dismissed"));
    } catch {
      // ignore storage errors
    }
  }, []);

  const remaining = setupRemaining(setupSteps);
  const required = setupSteps.filter((s) => !s.optional);
  const doneCount = required.filter((s) => s.done).length;
  const setupKey = `${doneCount}/${required.length}`;
  const setupDone = remaining === 0;
  const showSetupRow = !setupDone && dismissedSetupKey !== setupKey;
  const activeHref = matchActiveNav(pathname, setupDone);

  const initials = operatorHandle.slice(0, 2).toUpperCase();

  const renderNavBody = (collapsed: boolean, onNavigate?: () => void) => (
    <div className="flex h-full flex-col">
      <div className={cn("flex h-11 shrink-0 items-center justify-between border-b border-border px-2.5", collapsed && "justify-center px-1")}>
        <Link
          href="/"
          onClick={onNavigate}
          className="focus-ring flex items-center gap-2 rounded-md px-1 py-0.5 font-medium text-foreground"
        >
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <CpuIcon className="h-3.5 w-3.5" />
          </span>
          {!collapsed && <span className="truncate text-[13px] font-semibold">Software Factory</span>}
        </Link>
        {!collapsed && !onNavigate && (
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label="Collapse sidebar"
            className="focus-ring rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <PanelLeftIcon className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="p-2">
        <button
          type="button"
          onClick={() => {
            onNavigate?.();
            openPalette();
          }}
          className={cn(
            "focus-ring flex h-8 w-full items-center rounded-md border border-border bg-card px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground",
            collapsed ? "justify-center px-0" : "justify-between gap-2",
          )}
          aria-label="Search commands and jobs"
        >
          <span className="inline-flex items-center gap-1.5">
            <SearchIcon className="h-3.5 w-3.5 shrink-0" />
            {!collapsed && <span>Search…</span>}
          </span>
          {!collapsed && <Kbd>⌘K</Kbd>}
        </button>
      </div>

      <nav aria-label="Primary" className="flex-1 space-y-4 overflow-y-auto px-2 py-1">
        {NAV.map((group) => {
          const visible = group.items.filter((i) => !(i.hideWhenSetupDone && setupDone));
          if (visible.length === 0) return null;
          return (
            <div key={group.label}>
              {!collapsed && (
                <div className="mb-1 px-2 text-[11px] font-medium text-muted-foreground">
                  {group.label}
                </div>
              )}
              <ul className="space-y-0.5">
                {visible.map((item) => {
                  const active = activeHref === item.href;
                  const count = item.badgeKey === "inbox" ? inbox.length : 0;
                  const Icon = item.Icon;
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        onClick={onNavigate}
                        title={collapsed ? item.label : undefined}
                        className={cn(
                          "focus-ring relative flex h-8 items-center rounded-md text-[13px] transition-colors",
                          collapsed ? "justify-center px-0" : "justify-between px-2",
                          active
                            ? "bg-accent font-medium text-foreground"
                            : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                        )}
                      >
                        {active && (
                          <motion.span
                            layoutId={onNavigate ? "nav-active-mobile" : "nav-active-desktop"}
                            transition={{ type: "spring", stiffness: 500, damping: 40 }}
                            className="absolute inset-y-1 left-0 w-0.5 rounded-full bg-primary"
                          />
                        )}
                        <span className="inline-flex min-w-0 items-center gap-2">
                          <Icon className="h-4 w-4 shrink-0" />
                          {!collapsed && <span className="truncate">{item.label}</span>}
                        </span>
                        {count > 0 &&
                          (collapsed ? (
                            <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-primary" />
                          ) : (
                            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground tabular-nums">
                              {count}
                            </span>
                          ))}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>

      <div className="space-y-2 border-t border-border p-2">
        {showSetupRow && !collapsed && (
          <div className="group relative rounded-md border border-border bg-card p-2">
            <button
              type="button"
              aria-label="Dismiss setup progress"
              onClick={() => {
                setDismissedSetupKey(setupKey);
                try {
                  window.localStorage.setItem("factory_setup_dismissed", setupKey);
                } catch {
                  // ignore
                }
              }}
              className="absolute right-1.5 top-1.5 rounded p-0.5 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:opacity-100"
            >
              <XIcon className="h-3 w-3" />
            </button>
            <Link href="/setup" onClick={onNavigate} className="focus-ring block rounded">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground">Setup progress</span>
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {setupKey}
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${(doneCount / Math.max(1, required.length)) * 100}%` }}
                />
              </div>
            </Link>
          </div>
        )}

        <div className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className={cn(
              "focus-ring flex w-full items-center rounded-md px-1.5 py-1.5 text-left text-xs hover:bg-accent",
              collapsed ? "justify-center" : "gap-2",
            )}
            aria-expanded={menuOpen}
          >
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-card font-mono text-[10px] font-semibold text-foreground">
              {initials}
            </span>
            {!collapsed && (
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-foreground">{operatorHandle}</span>
                <span className="block truncate text-[10px] text-muted-foreground">
                  {proxyManaged ? "Proxy identity" : "Local operator"}
                </span>
              </span>
            )}
          </button>

          {menuOpen && (
            <div className="absolute bottom-full left-0 z-30 mb-1 w-48 rounded-lg border border-border bg-popover p-1 shadow-lg">
              <Link
                href="/settings/operator"
                onClick={() => {
                  setMenuOpen(false);
                  onNavigate?.();
                }}
                className="focus-ring flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-foreground hover:bg-accent"
              >
                <UserIcon className="h-3.5 w-3.5 text-muted-foreground" />
                <span>{proxyManaged ? "Operator info" : "Set display name"}</span>
              </Link>
              <button
                type="button"
                onClick={() => {
                  setTheme(resolvedTheme === "dark" ? "light" : "dark");
                  setMenuOpen(false);
                }}
                className="focus-ring flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-foreground hover:bg-accent"
              >
                {resolvedTheme === "dark" ? (
                  <SunIcon className="h-3.5 w-3.5 text-muted-foreground" />
                ) : (
                  <MoonIcon className="h-3.5 w-3.5 text-muted-foreground" />
                )}
                <span>{resolvedTheme === "dark" ? "Light mode" : "Dark mode"}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-dvh w-full bg-background">
      <a
        href="#content"
        className="focus-ring sr-only fixed left-2 top-2 z-50 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground focus:not-sr-only"
      >
        Skip to content
      </a>

      <aside
        className={cn(
          "sticky top-0 hidden h-dvh shrink-0 border-r border-border bg-sidebar transition-[width] duration-150 md:block",
          sidebarCollapsed ? "w-14" : "w-56",
        )}
      >
        {renderNavBody(sidebarCollapsed)}
      </aside>

      <Sheet
        open={mobileOpen}
        onClose={() => setMobileOpen(false)}
        title="Navigation"
      >
        {renderNavBody(false, () => setMobileOpen(false))}
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
