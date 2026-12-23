"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRightIcon, ArrowUpIcon, CircleAlertIcon, FolderGit2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { HARNESSES, nextSetupStep, type HarnessId } from "@factory/core";
import { createJobAction } from "@/app/actions";
import { Page } from "@/components/shell/page";
import { Button } from "@/components/ui/button";
import { EmptyPane } from "@/components/ui/controls";
import { KbdHint } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/primitives";
import { useBoard } from "@/live/board-provider";
import { isTypingTarget } from "@/live/format";
import { GooOrb } from "./goo-orb";

export const STARTERS: readonly { label: string; template: string }[] = [
  {
    label: "Fix a bug",
    template: "Fix [bug description] in [file or module] and add a regression test.",
  },
  {
    label: "Add tests",
    template: "Add unit tests covering [behavior or edge cases] in [module path].",
  },
  {
    label: "Build a feature",
    template: "Implement [feature summary] with clean validation and tests.",
  },
  {
    label: "Upgrade a dependency",
    template: "Upgrade [package name] to [target version] and verify the build passes.",
  },
];

const PLACEHOLDERS = [
  "Describe a task, bug fix, or pull request to ship…",
  "Fix the retry backoff calculation in the queue worker…",
  "Add validation tests for repository setup recipes…",
  "Upgrade a dependency and keep every check green…",
];

function makeUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `sub-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function HomeClient({
  repos,
  connectedHarnesses,
  defaultHarness,
  defaultModel,
}: {
  repos: readonly { fullName: string; defaultHarness: HarnessId | null; defaultModel: string | null }[];
  connectedHarnesses: readonly HarnessId[];
  defaultHarness: HarnessId;
  defaultModel: string | null;
}) {
  const router = useRouter();
  const { inbox, setupSteps, operatorHandle, feedStatus } = useBoard();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastCompEndRef = useRef<number>(0);

  const [greeting, setGreeting] = useState("Hello");
  const [placeholderIdx, setPlaceholderIdx] = useState(0);
  const [prompt, setPrompt] = useState("");
  const [repo, setRepo] = useState(repos[0]?.fullName ?? "");
  const [harness, setHarness] = useState<HarnessId>(defaultHarness);
  const [model, setModel] = useState(defaultModel ?? "");
  const [submissionId, setSubmissionId] = useState(makeUuid);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [composerGrowth, setComposerGrowth] = useState(0);

  useEffect(() => {
    const h = new Date().getHours();
    setGreeting(h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening");
  }, []);

  useEffect(() => {
    const onPageshow = (e: PageTransitionEvent) => {
      if (e.persisted) setSubmissionId(makeUuid());
    };
    window.addEventListener("pageshow", onPageshow);
    return () => window.removeEventListener("pageshow", onPageshow);
  }, []);

  useEffect(() => {
    if (prompt.length > 0) return;
    if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    const id = setInterval(() => {
      setPlaceholderIdx((i) => (i + 1) % PLACEHOLDERS.length);
    }, 3200);
    return () => clearInterval(id);
  }, [prompt.length]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const base = 76;
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect.height ?? base;
      setComposerGrowth(Math.max(0, Math.min(80, h - base)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (e.key === "/" || e.key.toLowerCase() === "c") {
        e.preventDefault();
        textareaRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const applyStarter = (template: string) => {
    setPrompt(template);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const start = template.indexOf("[");
      const end = template.indexOf("]");
      if (start !== -1 && end !== -1 && end > start) {
        el.setSelectionRange(start, end + 1);
      }
    });
  };

  const handleSubmit = async () => {
    if (submitting || !prompt.trim() || !repo) return;
    setSubmitting(true);
    setError(null);
    const res = await createJobAction({
      submissionId,
      repo,
      prompt: prompt.trim(),
      harness,
      model: model.trim() || null,
    });
    setSubmitting(false);
    if (!res.ok || !res.data) {
      setError(res.error ?? "Failed to queue job.");
      return;
    }
    setSubmissionId(makeUuid());
    setPrompt("");
    router.push(`/jobs/${encodeURIComponent(res.data.jobId)}`);
  };

  const nextStep = nextSetupStep(setupSteps);

  return (
    <Page
      title="Home"
      width="2xl"
      center
      actions={
        inbox.length > 0 ? (
          <Link
            href="/inbox"
            className="focus-ring inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary-text hover:bg-primary/15"
          >
            <CircleAlertIcon className="h-3.5 w-3.5" />
            <span className="tabular-nums">{inbox.length} needs you</span>
          </Link>
        ) : undefined
      }
      hints={
        <div className="flex items-center gap-3">
          <KbdHint keys={["/", "C"]} label="focus composer" />
          <KbdHint keys={["Enter"]} label="start job" />
          <KbdHint keys={["Shift+Enter"]} label="newline" />
        </div>
      }
    >
      <div className="flex flex-col items-center gap-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <GooOrb active={submitting} />
          <h2 className="text-2xl font-medium tracking-tight text-foreground md:text-[1.875rem]">
            {greeting}, {operatorHandle}
          </h2>
          {nextStep && (
            <Link
              href={nextStep.href}
              className="focus-ring inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground"
            >
              <span>Next setup step: {nextStep.label}</span>
              <ArrowRightIcon className="h-3 w-3" />
            </Link>
          )}
        </div>

        {repos.length === 0 ? (
          <EmptyPane
            className="w-full"
            icon={<FolderGit2Icon className="h-8 w-8" />}
            title="No repositories enabled yet"
            description="Add a GitHub repository so Software Factory can create branches, run checks, and open pull requests."
            action={
              <Link
                href="/repos"
                className="focus-ring inline-flex h-8 items-center rounded-md bg-primary px-3 text-[13px] font-medium text-primary-foreground hover:opacity-90"
              >
                Add repository
              </Link>
            }
          />
        ) : (
          <div className="w-full space-y-3">
            <div className="rounded-xl border border-input bg-card p-3 shadow-xs transition-colors focus-within:border-primary/50">
              <textarea
                ref={textareaRef}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onCompositionEnd={() => {
                  lastCompEndRef.current = performance.now();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    if (e.nativeEvent.isComposing || performance.now() - lastCompEndRef.current < 100) {
                      return;
                    }
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
                placeholder={PLACEHOLDERS[placeholderIdx]}
                rows={3}
                className="w-full resize-y bg-transparent text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground"
                aria-label="Job task prompt"
              />

              {error && (
                <p role="alert" className="mt-2 text-xs text-destructive-foreground">
                  {error}
                </p>
              )}

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Repository"
                    value={repo}
                    onChange={(e) => {
                      const next = e.target.value;
                      setRepo(next);
                      const matched = repos.find((r) => r.fullName === next);
                      if (matched?.defaultHarness) setHarness(matched.defaultHarness);
                      if (matched?.defaultModel !== undefined && matched.defaultModel !== null) {
                        setModel(matched.defaultModel);
                      }
                    }}
                    className="focus-ring h-7 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground"
                  >
                    {repos.map((r) => (
                      <option key={r.fullName} value={r.fullName}>
                        {r.fullName}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Coding harness"
                    value={harness}
                    onChange={(e) => setHarness(e.target.value as HarnessId)}
                    className="focus-ring h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                  >
                    {Object.values(HARNESSES).map((h) => {
                      const connected = connectedHarnesses.length === 0 || connectedHarnesses.includes(h.id);
                      return (
                        <option key={h.id} value={h.id} disabled={!connected}>
                          {h.label}
                          {!connected ? " (not connected)" : ""}
                        </option>
                      );
                    })}
                  </select>

                  <input
                    aria-label="Model override"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="Default model"
                    className="focus-ring h-7 w-32 rounded-md border border-border bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground"
                  />
                </div>

                <Button
                  size="sm"
                  disabled={submitting || !prompt.trim() || feedStatus === "offline"}
                  onClick={() => void handleSubmit()}
                  aria-label="Start job"
                >
                  {submitting ? <Spinner /> : <ArrowUpIcon className="h-3.5 w-3.5" />}
                  <span>Start</span>
                </Button>
              </div>
            </div>

            <div
              className="flex flex-wrap items-center justify-center gap-2 transition-[padding]"
              style={{ paddingTop: Math.max(0, 12 - composerGrowth / 6) }}
            >
              {STARTERS.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => applyStarter(s.template)}
                  className="focus-ring press rounded-full border border-border bg-card px-3 py-1 text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground"
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </Page>
  );
}
