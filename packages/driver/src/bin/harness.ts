import type { HarnessId } from "@factory/core";

export interface HarnessProfile {
  id: HarnessId;
  command: string;
  args: readonly string[];
  supportsSessionLoad: boolean;
  buildEnv: (credentialEnv: Record<string, string>, model: string | null) => Record<string, string>;
}

export const HARNESS_PROFILES: Readonly<Record<HarnessId, HarnessProfile>> = {
  claude: {
    id: "claude",
    command: "claude-agent-acp",
    args: [],
    supportsSessionLoad: true,
    buildEnv: (cred, model) => ({
      ...cred,
      ...(model ? { ANTHROPIC_MODEL: model } : {}),
    }),
  },
  opencode: {
    id: "opencode",
    command: "opencode",
    args: ["acp"],
    supportsSessionLoad: true,
    buildEnv: (cred, model) => ({
      ...cred,
      ...(model ? { OPENCODE_MODEL: model } : {}),
    }),
  },
  antigravity: {
    id: "antigravity",
    command: "agy",
    args: ["acp", "--process-per-session"],
    supportsSessionLoad: true,
    buildEnv: (cred, model) => ({
      ...cred,
      ...(model ? { GEMINI_MODEL: model } : {}),
    }),
  },
  cursor: {
    id: "cursor",
    command: "agent",
    args: ["--force", "--approve-mcps", "acp"],
    supportsSessionLoad: false,
    buildEnv: (cred, model) => ({
      ...cred,
      ...(model ? { CURSOR_MODEL: model } : {}),
    }),
  },
};
