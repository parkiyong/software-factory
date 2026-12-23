import type { ActorId, Stage } from "./ids.js";
import type { TurnKind } from "./turns.js";

export interface PromptContext {
  jobKey: string;
  title: string;
  description: string;
  repo: string;
  branch: string;
  note?: string | null;
  ciLogTail?: string | null;
  reviewComments?: readonly { path: string; line: number | null; body: string }[];
  resumeContext?: string | null;
}

export function turnPrompt(kind: TurnKind, ctx: PromptContext): string {
  const preamble = [
    `You are working on Software Factory job ${ctx.jobKey} in repository ${ctx.repo} on branch ${ctx.branch}.`,
    `You do NOT hold GitHub write credentials. Report progress and hand off changes strictly via the factory-report MCP tools:`,
    `- report_stage({ stage, summary }) for stage transitions (triage | investigating | implementing | verifying | pr)`,
    `- ask_question({ prompt, options }) if you need a human decision before continuing`,
    `- report_assessment({ confident, riskLevel, summary, testsRan }) before requesting a PR`,
    `- request_pr({ title, body, screenshots? }) when your changes are verified and ready to push`,
    `Never commit secrets, credentials, or edits under .github/.`,
  ].join("\n");

  const sections = [preamble];
  if (ctx.resumeContext) {
    sections.push(`## Prior session summary\n${ctx.resumeContext}`);
  }
  switch (kind) {
    case "initial":
      sections.push(`## Task\n${ctx.title}\n\n${ctx.description}`);
      break;
    case "answer":
      sections.push(`## Human answer\n${ctx.note ?? "(no text)"}`);
      break;
    case "steer":
      sections.push(`## Operator steering instruction\n${ctx.note ?? "(continue)"}`);
      break;
    case "handback":
      sections.push(
        `## Hand back from operator takeover\n${ctx.note ? `${ctx.note}\n\n` : ""}Inspect git status/diff, verify changes, and request a PR update to push any edits.`,
      );
      break;
    case "ci_fix":
      sections.push(
        `## CI checks failed\nFix the failures below and call request_pr once checks pass.\n\n\`\`\`\n${ctx.ciLogTail ?? "No log captured"}\n\`\`\``,
      );
      break;
    case "conflict":
      sections.push(`## Merge conflict with main\nFetch origin/main, resolve conflicts cleanly, re-run verification checks, and call request_pr.`);
      break;
    case "review": {
      const notes = (ctx.reviewComments ?? [])
        .map((c) => `- ${c.path}${c.line ? `:${c.line}` : ""}: ${c.body}`)
        .join("\n");
      sections.push(
        `## Review changes requested\n${ctx.note ? `${ctx.note}\n\n` : ""}${notes || "Address the reviewer feedback and call request_pr."}`,
      );
      break;
    }
    case "onboarding":
      sections.push(
        `## Repository onboarding\nInspect ${ctx.repo} and create .factory/setup.json defining runtimes, install, checks, secrets (names only), and warmKey lockfiles. Then call request_pr.`,
      );
      break;
  }

  return sections.join("\n\n");
}

export const MESSAGE_TEXT_MAX = 8_000;

export interface ActionState {
  stage: Stage;
  live: boolean;
  driver: ActorId | null;
  prNumber: number | null;
  commandsUnpushed: number;
  mergeEligible: boolean;
  mergeBlockers: readonly string[];
  hasOpenQuestion: boolean;
}

export interface JobActions {
  takeOver: { allowed: boolean; force: boolean; reason?: string };
  handBack: { allowed: boolean; reason?: string };
  stop: { allowed: boolean; reason?: string };
  steer: { allowed: boolean; reason?: string };
  interrupt: { allowed: boolean; reason?: string };
  answer: { allowed: boolean; reason?: string };
  merge: { allowed: boolean; reason?: string };
  requestChanges: { allowed: boolean; reason?: string };
  retry: { allowed: boolean; reason?: string };
  runCommand: { allowed: boolean; reason?: string };
}

export function jobActions(state: ActionState, me: ActorId): JobActions {
  const terminal = state.stage === "merged" || state.stage === "failed";
  const mine = state.driver === me;
  const takenByOther = state.driver !== null && !mine;

  return {
    takeOver: terminal
      ? { allowed: false, force: false, reason: `Job is already ${state.stage}` }
      : mine
        ? { allowed: false, force: false, reason: "You are already driving this job" }
        : { allowed: true, force: takenByOther },
    handBack: mine
      ? { allowed: true }
      : { allowed: false, reason: "Only the active driver can hand back" },
    stop: terminal
      ? { allowed: false, reason: `Job is already ${state.stage}` }
      : { allowed: true },
    steer: terminal
      ? { allowed: false, reason: `Job is already ${state.stage}` }
      : { allowed: true },
    interrupt: state.live
      ? { allowed: true }
      : { allowed: false, reason: "No turn is currently running" },
    answer: state.hasOpenQuestion
      ? { allowed: true }
      : { allowed: false, reason: "No open question" },
    merge:
      state.prNumber !== null && state.stage !== "merged" && state.mergeEligible
        ? { allowed: true }
        : {
            allowed: false,
            reason:
              state.prNumber === null
                ? "No open pull request"
                : state.stage === "merged"
                  ? "Pull request already merged"
                  : (state.mergeBlockers[0] ?? "Merge checks not yet met"),
          },
    requestChanges:
      state.prNumber !== null && !terminal
        ? { allowed: true }
        : { allowed: false, reason: "No active pull request" },
    retry:
      state.stage === "failed"
        ? { allowed: true }
        : { allowed: false, reason: "Only failed jobs can be retried" },
    runCommand: { allowed: true },
  };
}
