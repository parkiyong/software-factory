"use client";

import { CheckIcon, MessageSquarePlusIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { mergeJobAction, requestChangesAction } from "@/app/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/controls";
import { Spinner } from "@/components/ui/primitives";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { isTypingTarget, sanitizeUntrustedText } from "@/live/format";

interface DiffFile {
  path: string;
  additions: number;
  deletions: number;
  patch: string;
}

interface ReviewComment {
  id: string;
  path: string;
  line: number;
  body: string;
}

export function CodeReview({ jobId, canMerge }: { jobId: string; canMerge: boolean }) {
  const [files, setFiles] = useState<DiffFile[]>([]);
  const [baseSha, setBaseSha] = useState<string | null>(null);
  const [readAtMs, setReadAtMs] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"split" | "unified">("unified");
  const [activeIdx, setActiveIdx] = useState(0);
  const [viewed, setViewed] = useState<Set<string>>(new Set());
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [draftLine, setDraftLine] = useState<number | null>(null);
  const [draftBody, setDraftBody] = useState("");
  const [finishOpen, setFinishOpen] = useState(false);
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/lens/diff`, { cache: "no-store" });
      const json = (await res.json()) as {
        ok: boolean;
        value?: { base?: string; files?: DiffFile[] };
        readAtMs?: number;
        detail?: string;
      };
      if (!res.ok || !json.ok) {
        setError(json.detail ?? "Diff is unavailable.");
        setFiles([]);
      } else {
        setBaseSha(json.value?.base ?? "HEAD");
        setFiles(json.value?.files ?? []);
        setReadAtMs(json.readAtMs ?? Date.now());
      }
    } catch {
      setError("Failed to contact worker Lens service.");
    } finally {
      setLoading(false);
    }
  }, [jobId]);

  useEffect(() => {
    void load();
  }, [load]);

  const activeFile = files[activeIdx] ?? null;

  const lines = useMemo(() => {
    if (!activeFile) return [];
    return sanitizeUntrustedText(activeFile.patch).split("\n").map((text, i) => ({
      n: i + 1,
      text,
      kind: text.startsWith("+++") || text.startsWith("---")
        ? "meta"
        : text.startsWith("@@")
          ? "hunk"
          : text.startsWith("+")
            ? "add"
            : text.startsWith("-")
              ? "del"
              : "ctx",
    }));
  }, [activeFile]);

  const toggleViewed = useCallback((path: string) => {
    setViewed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "j" && files.length > 0) {
        e.preventDefault();
        setActiveIdx((i) => Math.min(files.length - 1, i + 1));
      } else if (k === "k" && files.length > 0) {
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
      } else if (k === "v" && activeFile) {
        e.preventDefault();
        toggleViewed(activeFile.path);
      } else if (k === "s") {
        e.preventDefault();
        setMode((m) => (m === "split" ? "unified" : "split"));
      } else if (k === "c" && activeFile) {
        e.preventDefault();
        setDraftLine(1);
      } else if (k === "n" && comments.length > 0) {
        e.preventDefault();
        const next = comments.find((c) => c.path !== activeFile?.path) ?? comments[0];
        if (next) {
          const idx = files.findIndex((f) => f.path === next.path);
          if (idx !== -1) setActiveIdx(idx);
        }
      } else if (k === "r") {
        e.preventDefault();
        setFinishOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeFile, comments, files, toggleViewed]);

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-10 text-xs text-muted-foreground">
        <Spinner />
        <span>Reading diff via worker Lens RPC…</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-lg border border-border bg-card p-5 text-xs text-muted-foreground">
        <p className="text-foreground font-medium">Diff unavailable</p>
        <p className="mt-1">{error}</p>
        <Button size="sm" variant="secondary" className="mt-3" onClick={() => void load()}>
          <RefreshCwIcon className="h-3.5 w-3.5" />
          <span>Retry</span>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium tabular-nums">{files.length} changed files</span>
          {baseSha && <Badge variant="outline" className="font-mono">base {baseSha.slice(0, 8)}</Badge>}
          {readAtMs && (
            <span className="text-muted-foreground tabular-nums">
              read {new Date(readAtMs).toLocaleTimeString()}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <SegmentedControl
            ariaLabel="Diff layout"
            value={mode}
            onChange={setMode}
            options={[
              { value: "unified", label: "Unified" },
              { value: "split", label: "Split" },
            ]}
          />
          <Button size="sm" variant="ghost" onClick={() => void load()}>
            <RefreshCwIcon className="h-3.5 w-3.5" />
          </Button>
          <Button size="sm" onClick={() => setFinishOpen((v) => !v)}>
            Finish review ({comments.length})
          </Button>
        </div>
      </div>

      {finishOpen && (
        <div className="space-y-2 rounded-lg border border-primary/40 bg-card p-3">
          <Textarea
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Summary note for Request Changes…"
          />
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || (!summary.trim() && comments.length === 0)}
              onClick={async () => {
                setBusy(true);
                await requestChangesAction({ jobId, summary, comments });
                setBusy(false);
                setComments([]);
                setSummary("");
                setFinishOpen(false);
              }}
            >
              Request changes
            </Button>
            {canMerge && (
              <Button
                size="sm"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  await mergeJobAction({ jobId });
                  setBusy(false);
                  setFinishOpen(false);
                }}
              >
                Approve &amp; Merge
              </Button>
            )}
          </div>
        </div>
      )}

      {files.length === 0 ? (
        <p className="py-8 text-center text-xs text-muted-foreground">No uncommitted or branch changes found.</p>
      ) : (
        <div className="grid gap-3 @3xl:grid-cols-[220px_minmax(0,1fr)]">
          <ul className="max-h-[60dvh] space-y-1 overflow-y-auto rounded-lg border border-border bg-card p-2">
            {files.map((f, i) => {
              const isSeen = viewed.has(f.path);
              return (
                <li key={f.path}>
                  <button
                    type="button"
                    onClick={() => setActiveIdx(i)}
                    className={cn(
                      "focus-ring flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs",
                      i === activeIdx ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/50",
                    )}
                  >
                    <span className="truncate font-mono">{f.path}</span>
                    <span className="flex shrink-0 items-center gap-1 tabular-nums">
                      {isSeen && <CheckIcon className="h-3 w-3 text-success-foreground" />}
                      <span className="text-success-foreground">+{f.additions}</span>
                      <span className="text-destructive-foreground">-{f.deletions}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          {activeFile && (
            <div className="overflow-hidden rounded-lg border border-border bg-card">
              <div className="flex items-center justify-between border-b border-border px-3 py-2 text-xs">
                <span className="truncate font-mono font-medium">{activeFile.path}</span>
                <label className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={viewed.has(activeFile.path)}
                    onChange={() => toggleViewed(activeFile.path)}
                  />
                  <span>Viewed (V)</span>
                </label>
              </div>

              <div className={cn("overflow-x-auto font-mono text-xs leading-5", mode === "split" && "grid grid-cols-2 divide-x divide-border")}>
                {mode === "unified" ? (
                  <div className="min-w-max">
                    {lines.map((ln) => {
                      const lineComments = comments.filter((c) => c.path === activeFile.path && c.line === ln.n);
                      return (
                        <div key={ln.n}>
                          <div
                            className={cn(
                              "group flex items-start gap-2 px-2 hover:bg-accent/40",
                              ln.kind === "add" && "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300",
                              ln.kind === "del" && "bg-red-500/10 text-red-800 dark:text-red-300",
                              ln.kind === "hunk" && "bg-info/10 text-info-foreground",
                              ln.kind === "meta" && "text-muted-foreground",
                            )}
                          >
                            <button
                              type="button"
                              aria-label={`Comment on line ${ln.n}`}
                              onClick={() => setDraftLine(ln.n)}
                              className="w-8 shrink-0 text-right text-muted-foreground opacity-60 group-hover:opacity-100"
                            >
                              {ln.n}
                            </button>
                            <button
                              type="button"
                              aria-label="Add inline comment"
                              onClick={() => setDraftLine(ln.n)}
                              className="mt-0.5 opacity-0 group-hover:opacity-100 text-primary-text"
                            >
                              <MessageSquarePlusIcon className="h-3.5 w-3.5" />
                            </button>
                            <span className="whitespace-pre">{ln.text}</span>
                          </div>
                          {lineComments.map((c) => (
                            <div key={c.id} className="border-y border-primary/25 bg-primary/5 px-10 py-1.5 font-sans text-xs">
                              {c.body}
                            </div>
                          ))}
                          {draftLine === ln.n && (
                            <div className="flex flex-col gap-2 border-y border-border bg-muted/40 p-2 font-sans">
                              <Textarea
                                autoFocus
                                value={draftBody}
                                onChange={(e) => setDraftBody(e.target.value)}
                                placeholder={`Inline comment on ${activeFile.path}:${ln.n}`}
                                className="min-h-12"
                              />
                              <div className="flex justify-end gap-1.5">
                                <Button size="sm" variant="ghost" onClick={() => setDraftLine(null)}>Cancel</Button>
                                <Button
                                  size="sm"
                                  onClick={() => {
                                    if (!draftBody.trim()) return;
                                    setComments((prev) => [
                                      ...prev,
                                      { id: `${Date.now()}`, path: activeFile.path, line: ln.n, body: draftBody.trim() },
                                    ]);
                                    setDraftBody("");
                                    setDraftLine(null);
                                  }}
                                >
                                  Save comment
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <>
                    <div>
                      {lines
                        .filter((l) => l.kind !== "add")
                        .map((ln) => (
                          <div
                            key={`l-${ln.n}`}
                            className={cn(
                              "flex gap-2 px-2",
                              ln.kind === "del" && "bg-red-500/10 text-red-800 dark:text-red-300",
                              ln.kind === "hunk" && "bg-info/10 text-info-foreground",
                            )}
                          >
                            <span className="w-7 shrink-0 text-right text-muted-foreground">{ln.n}</span>
                            <span className="whitespace-pre">{ln.text}</span>
                          </div>
                        ))}
                    </div>
                    <div>
                      {lines
                        .filter((l) => l.kind !== "del")
                        .map((ln) => (
                          <div
                            key={`r-${ln.n}`}
                            className={cn(
                              "flex gap-2 px-2",
                              ln.kind === "add" && "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300",
                              ln.kind === "hunk" && "bg-info/10 text-info-foreground",
                            )}
                          >
                            <span className="w-7 shrink-0 text-right text-muted-foreground">{ln.n}</span>
                            <span className="whitespace-pre">{ln.text}</span>
                          </div>
                        ))}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
