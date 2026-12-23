"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  CheckCircle2Icon,
  ExternalLinkIcon,
  MessageSquareIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  answerQuestionAction,
  dismissInboxItemAction,
  mergeJobAction,
  requestChangesAction,
  retryJobAction,
} from "@/app/actions";
import { Page } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { KbdHint } from "@/components/ui/kbd";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useBoard } from "@/live/board-provider";
import { formatRelativeAge, isTypingTarget } from "@/live/format";
import { useNow } from "@/live/use-now";
import { InboxZero } from "./inbox-zero";

export function InboxClient() {
  const router = useRouter();
  const params = useSearchParams();
  const { inbox, feedStatus } = useBoard();
  const now = useNow();
  const deskRef = useRef<HTMLDivElement | null>(null);
  const answerRef = useRef<HTMLTextAreaElement | null>(null);

  const [selectedKey, setSelectedKey] = useState<string | null>(params.get("item"));
  const [dir, setDir] = useState<1 | -1>(1);
  const [answer, setAnswer] = useState("");
  const [reviewNote, setReviewNote] = useState("");
  const [retryNote, setRetryNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hadItems, setHadItems] = useState(inbox.length > 0);
  const [celebrate, setCelebrate] = useState(false);

  useEffect(() => {
    if (inbox.length > 0) {
      setHadItems(true);
    } else if (hadItems) {
      setCelebrate(true);
    }
  }, [inbox.length, hadItems]);

  const idx = Math.max(
    0,
    inbox.findIndex((i) => i.key === selectedKey),
  );
  const active = inbox[idx] ?? null;

  useEffect(() => {
    if (!active) return;
    if (active.key !== selectedKey) {
      setSelectedKey(active.key);
    }
    const url = new URL(window.location.href);
    url.searchParams.set("item", active.key);
    window.history.replaceState(null, "", url.toString());
  }, [active, selectedKey]);

  const step = useCallback(
    (delta: 1 | -1) => {
      if (inbox.length === 0) return;
      setDir(delta);
      const next = (idx + delta + inbox.length) % inbox.length;
      setSelectedKey(inbox[next]?.key ?? null);
      setAnswer("");
      setReviewNote("");
      setRetryNote("");
      setError(null);
    },
    [idx, inbox],
  );

  const handlePrimary = useCallback(async () => {
    if (!active || busy) return;
    setBusy(true);
    setError(null);
    let ok = false;
    let errMsg: string | undefined;

    if (active.kind === "question") {
      if (!answer.trim()) {
        setBusy(false);
        answerRef.current?.focus();
        return;
      }
      const r = await answerQuestionAction({ jobId: active.jobId, answer: answer.trim() });
      ok = r.ok;
      errMsg = r.error;
    } else if (active.kind === "pr_review") {
      const r = await mergeJobAction({ jobId: active.jobId });
      ok = r.ok;
      errMsg = r.error;
    } else {
      const r = await retryJobAction({ jobId: active.jobId, note: retryNote.trim() || undefined });
      ok = r.ok;
      errMsg = r.error;
    }

    setBusy(false);
    if (!ok) {
      setError(errMsg ?? "Action failed.");
      return;
    }
    setAnswer("");
    setRetryNote("");
    deskRef.current?.focus();
  }, [active, answer, busy, retryNote]);

  const handleDismiss = useCallback(async () => {
    if (!active || busy) return;
    setBusy(true);
    setError(null);
    const r = await dismissInboxItemAction({ jobId: active.jobId, itemKey: active.key });
    setBusy(false);
    if (!r.ok) {
      setError(r.error ?? "Failed to dismiss.");
      return;
    }
    deskRef.current?.focus();
  }, [active, busy]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) {
        if (e.key === "Escape") {
          (e.target as HTMLElement).blur();
          deskRef.current?.focus();
        }
        return;
      }
      if (e.key.toLowerCase() === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        step(1);
      } else if (e.key.toLowerCase() === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        step(-1);
      } else if (e.key === "Enter" && active) {
        e.preventDefault();
        router.push(`/jobs/${encodeURIComponent(active.jobId)}`);
      } else if (e.key.toLowerCase() === "y" && active) {
        e.preventDefault();
        void handlePrimary();
      } else if (e.key.toLowerCase() === "n" && active) {
        e.preventDefault();
        void handleDismiss();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, handleDismiss, handlePrimary, router, step]);

  return (
    <Page
      title="Inbox"
      width="3xl"
      trail={
        inbox.length > 0 ? (
          <span className="tabular-nums">
            {idx + 1} of {inbox.length}
          </span>
        ) : undefined
      }
      hints={
        <div className="flex items-center gap-3">
          <KbdHint keys={["J", "K"]} label="move" />
          <KbdHint keys={["Enter"]} label="open job" />
          <KbdHint keys={["Y"]} label="confirm" />
          <KbdHint keys={["N"]} label="dismiss" />
        </div>
      }
    >
      <div ref={deskRef} tabIndex={-1} className="outline-none">
        {inbox.length === 0 ? (
          <InboxZero celebrate={celebrate} />
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Attention queue">
              {inbox.map((item) => {
                const isSel = item.key === active?.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    aria-selected={isSel}
                    onClick={() => {
                      setDir(1);
                      setSelectedKey(item.key);
                      setError(null);
                    }}
                    className={cn(
                      "focus-ring inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
                      isSel
                        ? "border-primary bg-primary/10 font-medium text-primary-text"
                        : "border-border bg-card text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span className="font-mono">{item.jobKey}</span>
                    <span className="opacity-70">{item.kind.replace("_", " ")}</span>
                  </button>
                );
              })}
            </div>

            <AnimatePresence mode="wait" initial={false}>
              {active && (
                <motion.div
                  key={active.key}
                  initial={{ opacity: 0, x: dir * 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, y: -12 }}
                  transition={{ duration: 0.18 }}
                >
                  <Card className="border-primary/30">
                    <CardContent className="space-y-4 p-5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            <Badge variant={active.kind === "revert_failed" || active.kind === "failed" ? "destructive" : "primary"}>
                              {active.kind === "question" && <MessageSquareIcon className="h-3 w-3" />}
                              {active.kind === "pr_review" && <CheckCircle2Icon className="h-3 w-3" />}
                              {(active.kind === "failed" || active.kind === "revert_failed") && (
                                <TriangleAlertIcon className="h-3 w-3" />
                              )}
                              <span>{active.kind.replace("_", " ")}</span>
                            </Badge>
                            <span className="font-mono">{active.jobKey}</span>
                            <span className="font-mono">{active.repo}</span>
                            <span>{formatRelativeAge(active.createdAtMs, now)}</span>
                          </div>
                          <h2 className="text-base font-medium text-foreground">{active.title}</h2>
                        </div>
                        <Link
                          href={`/jobs/${encodeURIComponent(active.jobId)}`}
                          className="focus-ring inline-flex shrink-0 items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground"
                        >
                          <span>Open job</span>
                          <ExternalLinkIcon className="h-3 w-3" />
                        </Link>
                      </div>

                      <p className="rounded-md border border-border bg-muted/40 p-3 text-[13px] leading-relaxed whitespace-pre-wrap">
                        {active.summary}
                      </p>

                      {error && (
                        <p role="alert" className="text-xs text-destructive-foreground">
                          {error}
                        </p>
                      )}

                      {active.kind === "question" && (
                        <div className="space-y-3">
                          {active.options.length > 0 && (
                            <div className="flex flex-wrap gap-2">
                              {active.options.map((opt) => (
                                <Button
                                  key={opt}
                                  size="sm"
                                  variant="secondary"
                                  disabled={busy || feedStatus === "offline"}
                                  onClick={async () => {
                                    setBusy(true);
                                    await answerQuestionAction({ jobId: active.jobId, answer: opt });
                                    setBusy(false);
                                    deskRef.current?.focus();
                                  }}
                                >
                                  {opt}
                                </Button>
                              ))}
                            </div>
                          )}
                          <Textarea
                            ref={answerRef}
                            value={answer}
                            onChange={(e) => setAnswer(e.target.value)}
                            placeholder="Write your answer… (Esc to blur)"
                            data-question-answer="true"
                          />
                          <div className="flex items-center justify-end gap-2">
                            <Button variant="ghost" size="sm" onClick={() => void handleDismiss()} disabled={busy}>
                              Dismiss (N)
                            </Button>
                            <Button size="sm" onClick={() => void handlePrimary()} disabled={busy || !answer.trim() || feedStatus === "offline"}>
                              Send answer
                            </Button>
                          </div>
                        </div>
                      )}

                      {active.kind === "pr_review" && (
                        <div className="space-y-3">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            {active.prUrl && (
                              <a
                                href={active.prUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="focus-ring inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 font-mono hover:text-foreground"
                              >
                                PR #{active.prNumber}
                                <ExternalLinkIcon className="h-3 w-3" />
                              </a>
                            )}
                            {active.checks && (
                              <Badge variant={active.checks.status === "passed" ? "success" : "warning"}>
                                Checks {active.checks.passed}/{active.checks.total}
                              </Badge>
                            )}
                          </div>
                          <Textarea
                            value={reviewNote}
                            onChange={(e) => setReviewNote(e.target.value)}
                            placeholder="Optional note to request changes instead of merging…"
                          />
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <Button variant="ghost" size="sm" onClick={() => void handleDismiss()} disabled={busy}>
                              Dismiss (N)
                            </Button>
                            <div className="flex items-center gap-2">
                              {reviewNote.trim() && (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  disabled={busy || feedStatus === "offline"}
                                  onClick={async () => {
                                    setBusy(true);
                                    const r = await requestChangesAction({
                                      jobId: active.jobId,
                                      summary: reviewNote.trim(),
                                    });
                                    setBusy(false);
                                    if (!r.ok) setError(r.error ?? "Failed.");
                                    else setReviewNote("");
                                  }}
                                >
                                  Request changes
                                </Button>
                              )}
                              <Button size="sm" onClick={() => void handlePrimary()} disabled={busy || feedStatus === "offline"}>
                                Approve &amp; Merge (Y)
                              </Button>
                            </div>
                          </div>
                        </div>
                      )}

                      {(active.kind === "failed" || active.kind === "revert_failed") && (
                        <div className="space-y-3">
                          <Textarea
                            value={retryNote}
                            onChange={(e) => setRetryNote(e.target.value)}
                            placeholder="Optional guidance for the next attempt…"
                          />
                          <div className="flex items-center justify-between gap-2">
                            <Button variant="ghost" size="sm" onClick={() => void handleDismiss()} disabled={busy}>
                              Dismiss (N)
                            </Button>
                            <Button size="sm" onClick={() => void handlePrimary()} disabled={busy || feedStatus === "offline"}>
                              <RotateCcwIcon className="h-3.5 w-3.5" />
                              <span>{active.kind === "revert_failed" ? "Retry Revert (Y)" : "Retry Job (Y)"}</span>
                            </Button>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}
      </div>
    </Page>
  );
}
