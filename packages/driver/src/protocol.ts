import type { HarnessId } from "@factory/core";
import type { ScreenshotClaim } from "@factory/events";

export const SANDBOX_ROOT_DEFAULT = "/workspace";
export const FACTORY_BIN_DIR_DEFAULT = "/opt/factory/bin";

export interface SandboxPaths {
  workspaceDir: string;
  repoDir: string;
  turnsDir: string;
  screenshotsDir: string;
  binDir: string;
  driverBin: string;
  reportMcpBin: string;
}

export function sandboxPaths(
  workspaceDir = SANDBOX_ROOT_DEFAULT,
  binDir = FACTORY_BIN_DIR_DEFAULT,
): SandboxPaths {
  return {
    workspaceDir,
    repoDir: `${workspaceDir}/repo`,
    turnsDir: `${workspaceDir}/.factory-turns`,
    screenshotsDir: `${workspaceDir}/.screenshots`,
    binDir,
    driverBin: `${binDir}/driver.mjs`,
    reportMcpBin: `${binDir}/report-mcp.mjs`,
  };
}

export function turnDirOf(paths: SandboxPaths, turnId: string): string {
  const safe = turnId.replace(/[^a-zA-Z0-9_.-]/g, "_");
  return `${paths.turnsDir}/${safe}`;
}

export interface TurnInput {
  turnId: string;
  jobId: string;
  jobKey: string;
  harness: HarnessId;
  model: string | null;
  prompt: string;
  sessionId: string | null;
  env?: Record<string, string>;
  secretsToScrub?: string[];
  commandOverride?: { command: string; args: string[] };
}

export interface ControlMessage {
  id: string;
  kind: "steer" | "interrupt" | "stop";
  text?: string;
  createdAt: string;
}

export interface StartResult {
  pid: number;
  alreadyRunning: boolean;
}

export type LensKind = "diff" | "tree" | "file";

export interface DiffFile {
  path: string;
  status: "modified" | "added" | "deleted" | "renamed";
  additions: number;
  deletions: number;
  patch: string;
}

export interface DiffView {
  base: string;
  head: string;
  files: DiffFile[];
  omitted: number;
}

export interface TreeEntry {
  path: string;
  kind: "file" | "dir";
  size: number;
}

export interface TreeView {
  entries: TreeEntry[];
  truncated: boolean;
}

export interface FileView {
  path: string;
  content: string;
  truncated: boolean;
  binary: boolean;
}

export interface ChangeEntry {
  path: string;
  mode: "100644" | "100755" | "deleted";
  contentBase64?: string;
}

export interface ChangesBundle {
  baseSha: string;
  headSha: string;
  changes: ChangeEntry[];
  truncated: boolean;
}

export interface ScreenshotReadout {
  name: string;
  caption: string;
  dataBase64: string | null;
  error?: string;
}

export interface ReportRequest {
  tool: "report_stage" | "ask_question" | "request_pr" | "report_assessment";
  args: Record<string, unknown>;
}

export interface ReportReply {
  ok: boolean;
  message: string;
  seq?: number;
}

export interface ScreenshotsInput {
  turnId: string;
  claims: ScreenshotClaim[];
}
