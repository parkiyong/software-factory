import fs from "node:fs";
import path from "node:path";
import type { SandboxId } from "@factory/core";
import type { ScreenshotClaim } from "@factory/events";
import type { SandboxProvider } from "@factory/sandbox";
import {
  sandboxPaths,
  turnDirOf,
  type ChangesBundle,
  type ControlMessage,
  type DiffView,
  type FileView,
  type LensKind,
  type SandboxPaths,
  type ScreenshotReadout,
  type StartResult,
  type TreeView,
  type TurnInput,
} from "./protocol.js";

function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface DriverHostOptions {
  bundleDir?: string;
  paths?: SandboxPaths;
  nodeBin?: string;
}

const DEFAULT_BUNDLE_DIR = path.resolve(import.meta.dirname, "../dist");

export class DriverHost {
  public readonly paths: SandboxPaths;
  private readonly bundleDir: string;
  private readonly nodeBin: string;

  constructor(
    private readonly provider: SandboxProvider,
    private readonly sandboxId: SandboxId,
    opts: DriverHostOptions = {},
  ) {
    this.paths = opts.paths ?? sandboxPaths();
    this.bundleDir = opts.bundleDir ?? DEFAULT_BUNDLE_DIR;
    this.nodeBin = opts.nodeBin ?? "node";
  }

  async install(): Promise<void> {
    const driverJs = fs.readFileSync(path.join(this.bundleDir, "driver.mjs"));
    const mcpJs = fs.readFileSync(path.join(this.bundleDir, "report-mcp.mjs"));
    await this.provider.exec(
      this.sandboxId,
      `mkdir -p ${shQuote(this.paths.binDir)} ${shQuote(this.paths.repoDir)} ${shQuote(this.paths.turnsDir)} ${shQuote(this.paths.screenshotsDir)}`,
    );
    await this.provider.writeFile(this.sandboxId, this.paths.driverBin, driverJs);
    await this.provider.writeFile(this.sandboxId, this.paths.reportMcpBin, mcpJs);
  }

  async putInput(input: TurnInput): Promise<void> {
    const dir = turnDirOf(this.paths, input.turnId);
    await this.provider.exec(this.sandboxId, `mkdir -p ${shQuote(dir)} ${shQuote(`${dir}/control`)}`);
    await this.provider.writeFile(this.sandboxId, `${dir}/input.json`, JSON.stringify(input));
  }

  async start(turnId: string): Promise<StartResult> {
    const dir = turnDirOf(this.paths, turnId);
    const res = await this.provider.exec(
      this.sandboxId,
      `${shQuote(this.nodeBin)} ${shQuote(this.paths.driverBin)} start ${shQuote(dir)} --repo ${shQuote(this.paths.repoDir)} --report-mcp ${shQuote(this.paths.reportMcpBin)}`,
    );
    if (res.exitCode !== 0) {
      throw new Error(`driver start failed (${res.exitCode}): ${res.stderr || res.stdout}`);
    }
    return JSON.parse(res.stdout.trim()) as StartResult;
  }

  async follow(
    turnId: string,
    afterSeq: number,
    onLine: (line: string) => void,
    opts: { signal?: AbortSignal; maxDurationMs?: number } = {},
  ): Promise<void> {
    const dir = turnDirOf(this.paths, turnId);
    const maxMs = opts.maxDurationMs ?? 10 * 60_000;
    let partial = "";
    await this.provider.execStream(
      this.sandboxId,
      `${shQuote(this.nodeBin)} ${shQuote(this.paths.driverBin)} follow ${shQuote(dir)} --after ${afterSeq} --max-ms ${maxMs}`,
      {
        signal: opts.signal,
        timeoutMs: maxMs + 30_000,
        onData: (stream, chunk) => {
          if (stream !== "stdout") return;
          partial += chunk;
          let nl: number;
          while ((nl = partial.indexOf("\n")) !== -1) {
            const line = partial.slice(0, nl).trim();
            partial = partial.slice(nl + 1);
            if (line) onLine(line);
          }
        },
      },
    );
    if (partial.trim()) onLine(partial.trim());
  }

  async sendControl(turnId: string, msg: ControlMessage): Promise<void> {
    const dir = turnDirOf(this.paths, turnId);
    const res = await this.provider.exec(
      this.sandboxId,
      `${shQuote(this.nodeBin)} ${shQuote(this.paths.driverBin)} control ${shQuote(dir)} --json ${shQuote(JSON.stringify(msg))}`,
    );
    if (res.exitCode !== 0) {
      throw new Error(`driver control failed (${res.exitCode}): ${res.stderr}`);
    }
  }

  async lens(kind: "diff", params?: { base?: string }): Promise<DiffView>;
  async lens(kind: "tree"): Promise<TreeView>;
  async lens(kind: "file", params: { path: string }): Promise<FileView>;
  async lens(kind: LensKind, params: { base?: string; path?: string } = {}): Promise<DiffView | TreeView | FileView> {
    const extra =
      kind === "diff" && params.base
        ? ` --base ${shQuote(params.base)}`
        : kind === "file"
          ? ` --path ${shQuote(params.path ?? "")}`
          : "";
    const res = await this.provider.exec(
      this.sandboxId,
      `${shQuote(this.nodeBin)} ${shQuote(this.paths.driverBin)} lens ${kind} --repo ${shQuote(this.paths.repoDir)}${extra}`,
    );
    if (res.exitCode !== 0) {
      throw new Error(`lens ${kind} failed (${res.exitCode}): ${res.stderr || res.stdout}`);
    }
    return JSON.parse(res.stdout.trim()) as DiffView | TreeView | FileView;
  }

  async changes(base = "HEAD"): Promise<ChangesBundle> {
    const res = await this.provider.exec(
      this.sandboxId,
      `${shQuote(this.nodeBin)} ${shQuote(this.paths.driverBin)} changes --repo ${shQuote(this.paths.repoDir)} --base ${shQuote(base)}`,
    );
    if (res.exitCode !== 0) {
      throw new Error(`changes failed (${res.exitCode}): ${res.stderr || res.stdout}`);
    }
    return JSON.parse(res.stdout.trim()) as ChangesBundle;
  }

  async screenshots(turnId: string, claims: ScreenshotClaim[]): Promise<ScreenshotReadout[] | null> {
    if (claims.length === 0) return [];
    const payload = JSON.stringify({ turnId, claims });
    const res = await this.provider.exec(
      this.sandboxId,
      `${shQuote(this.nodeBin)} ${shQuote(this.paths.driverBin)} screenshots ${shQuote(payload)} --dir ${shQuote(this.paths.screenshotsDir)}`,
    );
    if (res.exitCode !== 0) return null;
    try {
      return JSON.parse(res.stdout.trim()) as ScreenshotReadout[];
    } catch {
      return null;
    }
  }

  async execCommand(
    command: string,
    timeoutMs = 120_000,
  ): Promise<{ exitCode: number | null; output: string; timedOut: boolean }> {
    const res = await this.provider.exec(
      this.sandboxId,
      `${shQuote(this.nodeBin)} ${shQuote(this.paths.driverBin)} exec-command --repo ${shQuote(this.paths.repoDir)} --cmd ${shQuote(command)} --timeout-ms ${timeoutMs}`,
      { timeoutMs: timeoutMs + 15_000 },
    );
    if (res.exitCode !== 0) {
      throw new Error(`exec-command failed (${res.exitCode}): ${res.stderr || res.stdout}`);
    }
    return JSON.parse(res.stdout.trim()) as { exitCode: number | null; output: string; timedOut: boolean };
  }
}

export * from "./protocol.js";
export { HARNESS_PROFILES } from "./bin/harness.js";
