"use client";

import {
  CheckCircle2Icon,
  ChevronDownIcon,
  ExternalLinkIcon,
  FileIcon,
  FolderIcon,
  HandIcon,
  PlayIcon,
  SquareIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { computeUsd, type Stage } from "@factory/core";
import {
  answerQuestionAction,
  handBackJobAction,
  interruptJobAction,
  mergeJobAction,
  retryJobAction,
  runCommandAction,
  steerJobAction,
  stopJobAction,
  takeOverJobAction,
} from "@/app/actions";
import { AsciiSweep } from "@/components/ascii/ascii-sweep";
import { RollingNumber } from "@/components/rolling-number";
import { StageBadge } from "@/components/stage-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog } from "@/components/ui/overlays";
import { Spinner } from "@/components/ui/primitives";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { formatDurationMs, formatRelativeAge, formatTokens, formatUsd, sanitizeUntrustedText } from "@/live/format";
import { useJobFeed } from "@/live/use-job-feed";
import { useNow } from "@/live/use-now";
import type { JobDetailData } from "@/services";
import { CodeReview } from "./code-review";

type TabId = "timeline" | "diff" | "files" | "command" | "activity";

const TABS: readonly { id: TabId; label: string }[] = [
  { id: "timeline", label: "Timeline" },
  { id: "diff", label: "Diff" },
  { id: "files", label: "Files" },
  { id: "command", label: "Command" },
  { id: "activity", label: "History" },
];

export function JobDetail({
  initial,
  computeUsdPerHour,
  operatorHandle,
  titled = true,
}: {
  initial: JobDetailData;
  computeUsdPerHour: number;
  operatorHandle: string;
  titled?: boolean;
}) {
  const { events } = useJobFeed(initial.id, initial.events, initial.latestSeq);
  const now = useNow();

  const [tab, setTab] = useState<TabId>("timeline");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [stopConfirmOpen, setStopConfirmOpen] = useState(false);
  const [answer, setAnswer] = useState("");
  const [steer, setSteer] = useState("");
  const [cmdText, setCmdText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const driverBtnRef = useRef<HTMLButtonElement | null>(null);

  const stage = initial.stage as Stage;
  const activeTurn = initial.turns.find((t) => t.status === "running" || t.status === "pending");
  const totalTokens = initial.turns.reduce((acc, t) => acc + t.inputTokens + t.outputTokens, 0);
  const modelUsd = initial.turns.reduce((acc, t) => acc + (t.costUsd ?? 0), 0);
  const elapsedMs = (initial.finishedAtMs ?? now) - initial.claimedAtMs;
  const estComputeUsd = computeUsd(Math.floor(elapsedMs / 1000), computeUsdPerHour);
  const driverName = initial.driver?.replace(/^operator:/, "") ?? null;
  const isMe = driverName === operatorHandle;
  const latestEvidence = initial.attempts.find((a) => a.evidence?.stored.length)?.evidence?.stored ?? [];

  return (
    <div className="@container flex flex-col gap-4">
      {/* ReplayHeader */}
      <div className="space-y-2.5 rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge variant="outline" className="font-mono">{initial.repo}</Badge>
              <span className="font-mono">{initial.key}</span>
              {initial.prUrl && initial.prNumber !== null && (
                <a
                  href={initial.prUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="focus-ring inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 font-mono text-[11px] hover:text-foreground"
                >
                  PR #{initial.prNumber}
                  <ExternalLinkIcon className="h-3 w-3" />
                </a>
              )}
              {initial.workflowRunId && initial.hatchetDashboardUrl && (
                <a
                  href={`${initial.hatchetDashboardUrl.replace(/\/+$/, "")}/workflow-runs/${encodeURIComponent(initial.workflowRunId)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="focus-ring inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 font-mono text-[11px] hover:text-foreground"
                >
                  Workflow trace
                  <ExternalLinkIcon className="h-3 w-3" />
                </a>
              )}
              {initial.checks && (
                <Badge variant={initial.checks.status === "passed" ? "success" : initial.checks.status === "failed" ? "destructive" : "default"}>
                  Checks {initial.checks.passed}/{initial.checks.total}
                </Badge>
              )}
            </div>
            {titled && (
              <h1 className="text-base font-medium leading-snug text-foreground">{initial.title}</h1>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {driverName ? (
              <Button
                ref={driverBtnRef}
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  await handBackJobAction({ jobId: initial.id, startsTurn: initial.commandsUnpushed > 0 });
                  setBusy(false);
                  driverBtnRef.current?.focus();
                }}
              >
                <HandIcon className="h-3.5 w-3.5" />
                <span>{isMe ? "Hand back" : `Taken over by ${driverName}`}</span>
              </Button>
            ) : (
              <Button
                ref={driverBtnRef}
                size="sm"
                variant="secondary"
                disabled={busy || stage === "merged"}
                onClick={async () => {
                  setBusy(true);
                  await takeOverJobAction({ jobId: initial.id });
                  setBusy(false);
                  driverBtnRef.current?.focus();
                }}
              >
                <HandIcon className="h-3.5 w-3.5" />
                <span>Take over</span>
              </Button>
            )}

            {stage !== "merged" && stage !== "failed" && (
              <Button size="sm" variant="outline" onClick={() => setStopConfirmOpen(true)}>
                <SquareIcon className="h-3 w-3" />
                <span>Stop</span>
              </Button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <StageBadge stage={stage} live={Boolean(activeTurn)} muted={stage === "failed" && initial.stageCause === "stopped"} />
          <span className="font-mono">{initial.harness}{initial.model ? ` · ${initial.model}` : ""}</span>
          <span className="tabular-nums">{formatTokens(totalTokens)} tokens</span>
          <RollingNumber value={modelUsd + estComputeUsd} format={formatUsd} className="font-mono tabular-nums" />
          <span className="tabular-nums">{formatDurationMs(elapsedMs)}</span>
          {initial.commandsUnpushed > 0 && (
            <Badge variant="warning">
              {initial.commandsUnpushed} unpushed command{initial.commandsUnpushed === 1 ? "" : "s"}
            </Badge>
          )}
        </div>
      </div>

      {/* Fixed 5-Tab Bar */}
      <div className="flex items-center gap-1 border-b border-border" role="tablist" aria-label="Job sections">
        {TABS.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.id)}
              className={cn(
                "focus-ring -mb-px border-b-2 px-3 py-2 text-[13px] font-medium transition-colors",
                active
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Tab Body */}
      {tab === "timeline" && (
        <div className="space-y-4">
          {/* NextAction Focal Card */}
          {stage === "waiting" && initial.openQuestion && (
            <Card className="border-primary/40">
              <CardContent className="space-y-3 p-4">
                <div className="text-xs font-medium text-primary-text">Agent question</div>
                <p className="text-[13px] leading-relaxed whitespace-pre-wrap">{initial.openQuestion.prompt}</p>
                {initial.openQuestion.options.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {initial.openQuestion.options.map((opt) => (
                      <Button
                        key={opt}
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          await answerQuestionAction({ jobId: initial.id, answer: opt });
                          setBusy(false);
                        }}
                      >
                        {opt}
                      </Button>
                    ))}
                  </div>
                )}
                <Textarea
                  data-question-answer="true"
                  value={answer}
                  onChange={(e) => setAnswer(e.target.value)}
                  placeholder="Write your reply…"
                />
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    disabled={busy || !answer.trim()}
                    onClick={async () => {
                      setBusy(true);
                      await answerQuestionAction({ jobId: initial.id, answer: answer.trim() });
                      setAnswer("");
                      setBusy(false);
                    }}
                  >
                    Send answer
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {stage === "pr" && initial.ciState === "green" && (
            <Card className="border-primary/40">
              <CardContent className="flex flex-wrap items-center justify-between gap-2 p-4">
                <div className="text-xs">
                  <span className="font-medium text-foreground">PR #{initial.prNumber} checks are green.</span>{" "}
                  <span className="text-muted-foreground">Ready for review and merge.</span>
                </div>
                <Button size="sm" disabled={busy} onClick={async () => { setBusy(true); await mergeJobAction({ jobId: initial.id }); setBusy(false); }}>
                  Approve &amp; Merge
                </Button>
              </CardContent>
            </Card>
          )}

          {stage === "failed" && (
            <Card className="border-destructive/40">
              <CardContent className="flex flex-wrap items-center justify-between gap-2 p-4">
                <div className="text-xs">
                  <p className="font-medium text-destructive-foreground">Attempt {initial.activeAttempt} failed</p>
                  {initial.stopReason && <p className="mt-0.5 text-muted-foreground">{initial.stopReason}</p>}
                </div>
                <Button size="sm" disabled={busy} onClick={async () => { setBusy(true); await retryJobAction({ jobId: initial.id }); setBusy(false); }}>
                  Retry
                </Button>
              </CardContent>
            </Card>
          )}

          {activeTurn && (
            <div className="flex items-center gap-3 rounded-lg border border-info/30 bg-info/5 px-3 py-2 text-xs">
              <AsciiSweep label="Turn running" />
              <span className="text-info-foreground">Turn #{activeTurn.n} ({activeTurn.kind}) running…</span>
            </div>
          )}

          {/* Event Timeline Rail */}
          <div className="space-y-2 border-l border-border pl-4">
            {events.length === 0 ? (
              <p className="py-4 text-xs text-muted-foreground">No events recorded yet.</p>
            ) : (
              events.map((ev) => {
                const payload = ev.payload as Record<string, unknown>;
                const isTool = ev.type === "tool.started" || ev.type === "tool.finished";
                const isEdit = payload.kind === "edit";
                const isExec = payload.kind === "execute";
                return (
                  <div key={ev.seq} className="timeline-enter relative rounded-md border border-border bg-card px-3 py-2 text-xs">
                    <span
                      className={cn(
                        "absolute -left-[21px] top-3 h-2 w-2 rounded-full border border-background",
                        isEdit
                          ? "bg-orange-500"
                          : isExec
                            ? "bg-amber-500"
                            : ev.type === "turn.finished"
                              ? "bg-success"
                              : "bg-muted-foreground/60",
                      )}
                    />
                    <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5 font-mono">
                        {isTool && <WrenchIcon className={cn("h-3 w-3", isEdit ? "text-orange-500" : isExec ? "text-amber-500" : "")} />}
                        {ev.type === "turn.finished" && <CheckCircle2Icon className="h-3 w-3 text-success-foreground" />}
                        <span>{ev.type}</span>
                      </span>
                      <span className="tabular-nums">{formatRelativeAge(ev.createdAtMs, now)}</span>
                    </div>
                    {typeof payload.text === "string" && (
                      <p className="mt-1 whitespace-pre-wrap text-[13px] leading-relaxed text-foreground">
                        {sanitizeUntrustedText(payload.text)}
                      </p>
                    )}
                    {typeof payload.title === "string" && (
                      <p className="mt-1 font-mono text-foreground">{sanitizeUntrustedText(payload.title)}</p>
                    )}
                    {typeof payload.summary === "string" && (
                      <p className="mt-1 text-foreground">{sanitizeUntrustedText(payload.summary)}</p>
                    )}
                    {typeof payload.prompt === "string" && (
                      <p className="mt-1 text-foreground">{sanitizeUntrustedText(payload.prompt)}</p>
                    )}
                    {typeof payload.message === "string" && (
                      <p className="mt-1 text-foreground">{sanitizeUntrustedText(payload.message)}</p>
                    )}
                    {typeof payload.answer === "string" && (
                      <p className="mt-1 text-primary-text">{sanitizeUntrustedText(payload.answer)}</p>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {latestEvidence.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2">
              {latestEvidence.map((shot) => (
                <figure key={shot.blobSha} className="overflow-hidden rounded-lg border border-border bg-card">
                  <img
                    src={`/api/jobs/${encodeURIComponent(initial.id)}/screenshots/${encodeURIComponent(shot.blobSha)}`}
                    alt={shot.caption}
                    className="w-full object-cover"
                  />
                  <figcaption className="px-3 py-1.5 text-[11px] text-muted-foreground">{shot.caption}</figcaption>
                </figure>
              ))}
            </div>
          )}

          {/* Collapsible Details Accordion */}
          <div className="rounded-lg border border-border bg-card">
            <button
              type="button"
              onClick={() => setDetailsOpen((v) => !v)}
              className="focus-ring flex w-full items-center justify-between px-4 py-2.5 text-xs font-medium"
            >
              <span>Details &amp; Steering</span>
              <ChevronDownIcon className={cn("h-4 w-4 text-muted-foreground transition-transform", detailsOpen && "rotate-180")} />
            </button>
            {detailsOpen && (
              <div className="space-y-4 border-t border-border p-4 text-xs">
                <div>
                  <h3 className="font-medium text-foreground">Original prompt</h3>
                  <p className="mt-1 whitespace-pre-wrap rounded bg-muted/40 p-2.5 text-muted-foreground">
                    {initial.description}
                  </p>
                </div>
                <div className="space-y-2">
                  <h3 className="font-medium text-foreground">Send steer or message</h3>
                  <Textarea
                    value={steer}
                    onChange={(e) => setSteer(e.target.value)}
                    placeholder="Guide the agent on its next turn…"
                  />
                  <div className="flex items-center justify-between">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy || !activeTurn}
                      onClick={async () => {
                        setBusy(true);
                        await interruptJobAction({ jobId: initial.id });
                        setBusy(false);
                      }}
                    >
                      Interrupt turn
                    </Button>
                    <Button
                      size="sm"
                      disabled={busy || !steer.trim()}
                      onClick={async () => {
                        setBusy(true);
                        await steerJobAction({ jobId: initial.id, message: steer.trim() });
                        setSteer("");
                        setMsg("Steer queued.");
                        setBusy(false);
                      }}
                    >
                      Send steer
                    </Button>
                  </div>
                  {msg && <p className="text-[11px] text-success-foreground">{msg}</p>}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === "diff" && <CodeReview jobId={initial.id} canMerge={stage === "pr"} />}

      {tab === "files" && <FilesBrowser jobId={initial.id} />}

      {tab === "command" && (
        <div className="space-y-3">
          <div className="rounded-lg border border-border bg-card p-3">
            <Textarea
              value={cmdText}
              onChange={(e) => setCmdText(e.target.value)}
              placeholder="Run a shell command inside the job sandbox… (Enter to run)"
              className="min-h-14 font-mono text-xs"
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  if (!cmdText.trim() || busy) return;
                  void (async () => {
                    setBusy(true);
                    await runCommandAction({ jobId: initial.id, command: cmdText.trim() });
                    setCmdText("");
                    setBusy(false);
                  })();
                }
              }}
            />
            <div className="mt-2 flex justify-end">
              <Button
                size="sm"
                disabled={busy || !cmdText.trim()}
                onClick={async () => {
                  setBusy(true);
                  await runCommandAction({ jobId: initial.id, command: cmdText.trim() });
                  setCmdText("");
                  setBusy(false);
                }}
              >
                <PlayIcon className="h-3.5 w-3.5" />
                <span>Run command</span>
              </Button>
            </div>
          </div>
          <div className="space-y-2">
            {initial.commands.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">No commands run in this job yet.</p>
            ) : (
              initial.commands.map((c) => (
                <div key={c.id} className="overflow-hidden rounded-lg border border-border bg-card">
                  <div className="flex items-center justify-between border-b border-border bg-muted/30 px-3 py-1.5 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-mono">
                      <TerminalIcon className="h-3.5 w-3.5 text-amber-500" />
                      {c.command}
                    </span>
                    <Badge variant={c.status === "succeeded" ? "success" : c.status === "pending" ? "info" : "destructive"}>
                      {c.status}{c.exitCode !== null ? ` (${c.exitCode})` : ""}
                    </Badge>
                  </div>
                  {c.output && (
                    <pre className="max-h-60 overflow-auto p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
                      {sanitizeUntrustedText(c.output)}
                    </pre>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {tab === "activity" && (
        <div className="divide-y divide-border rounded-lg border border-border bg-card">
          {events.map((ev) => (
            <div key={ev.seq} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
              <span className="flex items-center gap-2">
                <span className="font-mono text-muted-foreground">#{ev.seq}</span>
                <span className="font-medium">{ev.type}</span>
                <span className="text-muted-foreground">{ev.actor ?? "factory"}</span>
              </span>
              <span className="text-muted-foreground tabular-nums">{formatRelativeAge(ev.createdAtMs, now)}</span>
            </div>
          ))}
        </div>
      )}

      <Dialog
        open={stopConfirmOpen}
        onClose={() => setStopConfirmOpen(false)}
        title="Stop job?"
        description="Stops active turns and suspends the sandbox. You can retry later."
      >
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => setStopConfirmOpen(false)}>Cancel</Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await stopJobAction({ jobId: initial.id });
              setBusy(false);
              setStopConfirmOpen(false);
            }}
          >
            Stop job
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

function FilesBrowser({ jobId }: { jobId: string }) {
  const [entries, setEntries] = useState<Array<{ path: string; size?: number }>>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/lens/tree`, { cache: "no-store" });
        const json = (await res.json()) as {
          ok: boolean;
          value?: { entries?: Array<{ path: string; size?: number }> };
          detail?: string;
        };
        if (!active) return;
        if (!res.ok || !json.ok) setError(json.detail ?? "File tree unavailable.");
        else setEntries(json.value?.entries ?? []);
      } catch {
        if (active) setError("Worker unreachable.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [jobId]);

  const openFile = async (rel: string) => {
    setSelected(rel);
    setContent("Loading…");
    const res = await fetch(
      `/api/jobs/${encodeURIComponent(jobId)}/lens/file?path=${encodeURIComponent(rel)}`,
      { cache: "no-store" },
    );
    const json = (await res.json()) as { ok: boolean; value?: { content?: string }; detail?: string };
    setContent(json.ok ? sanitizeUntrustedText(json.value?.content ?? "") : json.detail ?? "Unable to read file.");
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
        <Spinner />
        <span>Loading repository files…</span>
      </div>
    );
  }
  if (error) {
    return <p className="rounded-lg border border-border bg-card p-4 text-xs text-muted-foreground">{error}</p>;
  }

  return (
    <div className="grid gap-3 @3xl:grid-cols-[240px_minmax(0,1fr)]">
      <ul className="max-h-[60dvh] space-y-0.5 overflow-y-auto rounded-lg border border-border bg-card p-2">
        {entries.map((entry) => (
          <li key={entry.path}>
            <button
              type="button"
              onClick={() => void openFile(entry.path)}
              className={cn(
                "focus-ring flex w-full items-center gap-1.5 rounded px-2 py-1 text-left font-mono text-xs",
                selected === entry.path ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50",
              )}
            >
              {entry.path.includes("/") ? (
                <FolderIcon className="h-3 w-3 shrink-0" />
              ) : (
                <FileIcon className="h-3 w-3 shrink-0" />
              )}
              <span className="truncate">{entry.path}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="overflow-auto rounded-lg border border-border bg-card p-3">
        {selected ? (
          <pre className="font-mono text-xs leading-5 whitespace-pre text-[var(--foreground)]">
            {content}
          </pre>
        ) : (
          <p className="py-8 text-center text-xs text-muted-foreground">Select a file to inspect its contents.</p>
        )}
      </div>
    </div>
  );
}
