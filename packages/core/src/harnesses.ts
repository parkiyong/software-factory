import { z } from "zod";
import { HARNESS_IDS, type HarnessId } from "./ids.js";

export const AUTH_MODES = ["api_key", "setup_token", "login", "adc"] as const;
export const AuthMode = z.enum(AUTH_MODES);
export type AuthMode = z.infer<typeof AuthMode>;

export interface HarnessMeta {
  readonly id: HarnessId;
  readonly label: string;
  readonly shortLabel: string;
  readonly command: string;
  readonly defaultModel: string;
  readonly knownModels: readonly string[];
  readonly authModes: readonly AuthMode[];
  readonly supportsSessionResume: boolean;
  readonly termsNotice?: string;
}

export const HARNESSES: Readonly<Record<HarnessId, HarnessMeta>> = {
  claude: {
    id: "claude",
    label: "Claude Code",
    shortLabel: "Claude",
    command: "claude-agent-acp",
    defaultModel: "claude-sonnet-4-6",
    knownModels: ["claude-sonnet-4-6", "claude-opus-4-6", "claude-haiku-4-5"],
    authModes: ["api_key", "setup_token"],
    supportsSessionResume: true,
    termsNotice: "For shared team automation, prefer an Anthropic API key over a personal subscription token.",
  },
  opencode: {
    id: "opencode",
    label: "OpenCode",
    shortLabel: "OpenCode",
    command: "opencode acp",
    defaultModel: "anthropic/claude-sonnet-4-6",
    knownModels: ["anthropic/claude-sonnet-4-6", "google/gemini-2.5-pro", "openai/gpt-5"],
    authModes: ["api_key", "login"],
    supportsSessionResume: true,
  },
  antigravity: {
    id: "antigravity",
    label: "Antigravity",
    shortLabel: "Antigravity",
    command: "agy acp --process-per-session",
    defaultModel: "gemini-2.5-pro",
    knownModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
    authModes: ["api_key", "adc"],
    supportsSessionResume: true,
    termsNotice:
      "Use a Google AI Studio GEMINI_API_KEY or Google Cloud ADC for server-hosted automation rather than a personal consumer OAuth login.",
  },
  cursor: {
    id: "cursor",
    label: "Cursor CLI",
    shortLabel: "Cursor",
    command: "agent --force --approve-mcps acp",
    defaultModel: "auto",
    knownModels: ["auto", "claude-sonnet-4-6"],
    authModes: ["api_key", "login"],
    supportsSessionResume: false,
    termsNotice: "Cursor CLI falls back to a structured resume_context summary when session reload is unavailable.",
  },
};

export interface JobHarness {
  harness: HarnessId;
  model: string | null;
}

export interface HarnessCandidate {
  from: "ticket" | "repo" | "workspace";
  value: Partial<JobHarness> | null | undefined;
}

export function resolveHarness(candidates: readonly HarnessCandidate[]): JobHarness {
  let harness: HarnessId | undefined;
  let model: string | null | undefined;

  for (const candidate of candidates) {
    if (!candidate.value) continue;
    if (harness === undefined && candidate.value.harness) {
      harness = candidate.value.harness;
    }
    if (model === undefined && candidate.value.model !== undefined && candidate.value.model !== "") {
      model = candidate.value.model;
    }
  }

  return {
    harness: harness ?? HARNESS_IDS[0],
    model: model ?? null,
  };
}

export function harnessLabel(id: HarnessId): string {
  return HARNESSES[id].label;
}

export function modelLabel(model: string | null | undefined): string {
  return model && model.trim() !== "" ? model : "Default";
}

export function harnessLine(harness: HarnessId, model: string | null | undefined): string {
  const meta = HARNESSES[harness];
  return model && model.trim() !== "" ? `${meta.shortLabel} · ${model}` : meta.shortLabel;
}
