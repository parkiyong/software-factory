"use client";

import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowRightIcon,
  CommandIcon,
  KeyboardIcon,
  MoonIcon,
  PanelLeftIcon,
  PlusIcon,
  SearchIcon,
  SunIcon,
  UserIcon,
} from "lucide-react";
import { StageDot } from "@/components/stage-badge";
import { Dialog } from "@/components/ui/overlays";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { useBoard } from "@/live/board-provider";
import { isTypingTarget } from "@/live/format";
import { rankPaletteItems, type RankableItem } from "./rank";
import { KEYS } from "./shortcuts";

interface PaletteContextValue {
  openPalette: () => void;
  openShortcuts: () => void;
  toggleSidebar: () => void;
  sidebarCollapsed: boolean;
}

const PaletteContext = createContext<PaletteContextValue | null>(null);

interface PaletteEntry extends RankableItem {
  run: () => void;
  stage?: Parameters<typeof StageDot>[0]["stage"];
  icon?: ReactNode;
}

export function PaletteProvider({
  initialSidebarCollapsed,
  children,
}: {
  initialSidebarCollapsed: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const { cards } = useBoard();

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(initialSidebarCollapsed);
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      document.cookie = `sidebar_state=${next ? "collapsed" : "expanded"}; path=/; max-age=31536000; samesite=lax`;
      return next;
    });
  }, []);

  const openPalette = useCallback(() => {
    setQuery("");
    setSelectedIdx(0);
    setPaletteOpen(true);
  }, []);

  const openShortcuts = useCallback(() => {
    setShortcutsOpen(true);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setQuery("");
        setSelectedIdx(0);
        setPaletteOpen((v) => !v);
        return;
      }
      if (isTypingTarget(e.target)) return;
      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
      } else if (e.key === "[") {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const jobEntries: PaletteEntry[] = [...cards]
      .sort((a, b) => b.stageAtMs - a.stageAtMs)
      .map((c) => ({
        id: `job:${c.id}`,
        group: "Jobs",
        title: c.title,
        subtitle: `${c.key} · ${c.repo}`,
        keywords: `${c.key} ${c.repo} ${c.harness} ${c.stage}`,
        stage: c.stage,
        run: () => router.push(`/jobs/${encodeURIComponent(c.id)}`),
      }));

    const goTo: PaletteEntry[] = [
      { id: "go:home", group: "Go to", title: "Home", subtitle: "/", run: () => router.push("/") },
      { id: "go:inbox", group: "Go to", title: "Inbox", subtitle: "/inbox", run: () => router.push("/inbox") },
      { id: "go:jobs", group: "Go to", title: "Jobs", subtitle: "/jobs", run: () => router.push("/jobs") },
      { id: "go:board", group: "Go to", title: "Jobs → Board", subtitle: "/jobs?view=board", run: () => router.push("/jobs?view=board") },
      { id: "go:activity", group: "Go to", title: "Activity", subtitle: "/activity", run: () => router.push("/activity") },
      { id: "go:spend", group: "Go to", title: "Spend", subtitle: "/spend", run: () => router.push("/spend") },
      { id: "go:health", group: "Go to", title: "Health", subtitle: "/health", run: () => router.push("/health") },
      { id: "go:repos", group: "Go to", title: "Repositories", subtitle: "/repos", run: () => router.push("/repos") },
      { id: "go:settings", group: "Go to", title: "Settings → General", subtitle: "/settings", run: () => router.push("/settings") },
      { id: "go:harnesses", group: "Go to", title: "Settings → Harnesses", subtitle: "/settings/harnesses", run: () => router.push("/settings/harnesses") },
      { id: "go:integrations", group: "Go to", title: "Settings → Integrations", subtitle: "/settings/integrations", run: () => router.push("/settings/integrations") },
      { id: "go:operator", group: "Go to", title: "Settings → Operator", subtitle: "/settings/operator", run: () => router.push("/settings/operator") },
    ];

    const isDark = resolvedTheme === "dark";
    const actions: PaletteEntry[] = [
      {
        id: "act:new",
        group: "Actions",
        title: "New job",
        icon: <PlusIcon className="h-3.5 w-3.5" />,
        run: () => router.push("/"),
      },
      {
        id: "act:theme",
        group: "Actions",
        title: isDark ? "Switch to Light mode" : "Switch to Dark mode",
        icon: isDark ? <SunIcon className="h-3.5 w-3.5" /> : <MoonIcon className="h-3.5 w-3.5" />,
        run: () => setTheme(isDark ? "light" : "dark"),
      },
      {
        id: "act:sidebar",
        group: "Actions",
        title: sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar",
        icon: <PanelLeftIcon className="h-3.5 w-3.5" />,
        run: toggleSidebar,
      },
      {
        id: "act:keys",
        group: "Actions",
        title: "Keyboard shortcuts",
        icon: <KeyboardIcon className="h-3.5 w-3.5" />,
        run: () => setShortcutsOpen(true),
      },
      {
        id: "act:operator",
        group: "Actions",
        title: "Set operator name",
        icon: <UserIcon className="h-3.5 w-3.5" />,
        run: () => router.push("/settings/operator"),
      },
    ];

    return [...jobEntries, ...goTo, ...actions];
  }, [cards, resolvedTheme, router, setTheme, sidebarCollapsed, toggleSidebar]);

  const groups = useMemo(() => rankPaletteItems(entries, query), [entries, query]);
  const flat = useMemo(() => groups.flatMap((g) => g.items.map((x) => x.item)), [groups]);

  useEffect(() => {
    if (selectedIdx >= flat.length) setSelectedIdx(0);
  }, [flat.length, selectedIdx]);

  const ctxValue = useMemo<PaletteContextValue>(
    () => ({ openPalette, openShortcuts, toggleSidebar, sidebarCollapsed }),
    [openPalette, openShortcuts, toggleSidebar, sidebarCollapsed],
  );

  return (
    <PaletteContext.Provider value={ctxValue}>
      {children}

      <Dialog
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        title="Command Palette"
        className="max-w-xl"
      >
        <div className="flex items-center gap-2 rounded-md border border-input bg-card px-2.5">
          <SearchIcon className="h-3.5 w-3.5 text-muted-foreground" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelectedIdx((i) => (flat.length ? (i + 1) % flat.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelectedIdx((i) => (flat.length ? (i - 1 + flat.length) % flat.length : 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                const target = flat[selectedIdx];
                if (target) {
                  setPaletteOpen(false);
                  target.run();
                }
              }
            }}
            placeholder="Jump to a job, page, or action…"
            className="h-9 w-full bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
          />
          <Kbd>Esc</Kbd>
        </div>

        <div className="mt-3 max-h-80 space-y-3 overflow-y-auto">
          {groups.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">No matching commands.</p>
          ) : (
            groups.map((g) => (
              <div key={g.group}>
                <div className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">{g.group}</div>
                <div className="space-y-0.5">
                  {g.items.map(({ item }) => {
                    const idx = flat.indexOf(item);
                    const active = idx === selectedIdx;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onMouseEnter={() => setSelectedIdx(idx)}
                        onClick={() => {
                          setPaletteOpen(false);
                          item.run();
                        }}
                        className={cn(
                          "focus-ring flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[13px]",
                          active ? "bg-accent text-foreground" : "text-foreground/85 hover:bg-accent/60",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {item.stage ? (
                            <StageDot stage={item.stage} />
                          ) : item.icon ? (
                            <span className="text-muted-foreground">{item.icon}</span>
                          ) : (
                            <ArrowRightIcon className="h-3.5 w-3.5 text-muted-foreground" />
                          )}
                          <span className="truncate font-medium">{item.title}</span>
                          {item.subtitle && (
                            <span className="truncate font-mono text-[11px] text-muted-foreground">
                              {item.subtitle}
                            </span>
                          )}
                        </span>
                        {active && <CommandIcon className="h-3 w-3 shrink-0 text-muted-foreground" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </Dialog>

      <Dialog
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        title="Keyboard Shortcuts"
        description="Every keyboard shortcut handled across Software Factory."
        className="max-w-2xl"
      >
        <div className="grid gap-5 sm:grid-cols-2">
          {KEYS.map((group) => (
            <section key={group.id} className="space-y-1.5">
              <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                {group.title}
              </h3>
              <div className="divide-y divide-border rounded-md border border-border">
                {group.entries.map((entry) => (
                  <div
                    key={`${group.id}-${entry.action}`}
                    className="flex items-center justify-between gap-3 px-2.5 py-1.5 text-xs"
                  >
                    <span className="text-foreground/90">{entry.action}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {entry.keys.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </Dialog>
    </PaletteContext.Provider>
  );
}

export function usePalette(): PaletteContextValue {
  const ctx = useContext(PaletteContext);
  if (!ctx) throw new Error("usePalette must be used inside PaletteProvider");
  return ctx;
}
