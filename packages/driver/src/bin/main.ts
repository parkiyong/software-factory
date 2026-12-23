import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readOwnerPid } from "./claim.js";
import { followLog } from "./follow.js";
import { readChangesBundle, readDiffView, readFileView, readScreenshots, readTreeView, runBoundedCommand } from "./lens.js";
import { runDriverTurn } from "./runner.js";
import type { ControlMessage, ScreenshotsInput, StartResult } from "../protocol.js";

const selfPath = fileURLToPath(import.meta.url);
const defaultMcpPath = path.join(path.dirname(selfPath), "report-mcp.mjs");

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const idx = rest.indexOf(name);
    return idx === -1 ? undefined : rest[idx + 1];
  };

  switch (cmd) {
    case "start": {
      const turnDir = rest[0]!;
      const repoDir = flag("--repo") ?? "/workspace/repo";
      const reportMcp = flag("--report-mcp") ?? defaultMcpPath;
      const existing = readOwnerPid(turnDir);
      if (existing !== null) {
        const res: StartResult = { pid: existing, alreadyRunning: true };
        process.stdout.write(`${JSON.stringify(res)}\n`);
        return;
      }
      const child = spawn(process.execPath, [selfPath, "run", turnDir, "--repo", repoDir, "--report-mcp", reportMcp], {
        detached: true,
        stdio: "ignore",
      });
      if (child.pid) {
        fs.mkdirSync(turnDir, { recursive: true });
        fs.writeFileSync(path.join(turnDir, "owner.pid"), `${child.pid}\n`, "utf8");
      }
      child.unref();
      const res: StartResult = { pid: child.pid ?? 0, alreadyRunning: false };
      process.stdout.write(`${JSON.stringify(res)}\n`);
      return;
    }
    case "run": {
      const turnDir = rest[0]!;
      const repoDir = flag("--repo") ?? "/workspace/repo";
      const reportMcp = flag("--report-mcp") ?? defaultMcpPath;
      const outcome = await runDriverTurn(turnDir, repoDir, reportMcp);
      process.exitCode = outcome === "failed" ? 1 : 0;
      return;
    }
    case "follow": {
      const turnDir = rest[0]!;
      const after = Number.parseInt(flag("--after") ?? "0", 10) || 0;
      const maxDurationMs = Number.parseInt(flag("--max-ms") ?? "600000", 10) || 600_000;
      await followLog(turnDir, after, { maxDurationMs });
      return;
    }
    case "control": {
      const turnDir = rest[0]!;
      const payload = flag("--json") ?? rest[1] ?? "{}";
      const msg = JSON.parse(payload) as ControlMessage;
      const controlDir = path.join(turnDir, "control");
      fs.mkdirSync(controlDir, { recursive: true });
      const target = path.join(controlDir, `${Date.now()}-${msg.id}.json`);
      const tmp = `${target}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(msg), "utf8");
      fs.renameSync(tmp, target);
      return;
    }
    case "lens": {
      const kind = rest[0];
      const repoDir = flag("--repo") ?? "/workspace/repo";
      if (kind === "diff") {
        process.stdout.write(`${JSON.stringify(readDiffView(repoDir, flag("--base") ?? "HEAD"))}\n`);
      } else if (kind === "tree") {
        process.stdout.write(`${JSON.stringify(readTreeView(repoDir))}\n`);
      } else if (kind === "file") {
        const rel = flag("--path") ?? "";
        process.stdout.write(`${JSON.stringify(readFileView(repoDir, rel))}\n`);
      } else {
        throw new Error(`unknown lens kind: ${String(kind)}`);
      }
      return;
    }
    case "changes": {
      const repoDir = flag("--repo") ?? "/workspace/repo";
      const base = flag("--base") ?? "HEAD";
      process.stdout.write(`${JSON.stringify(readChangesBundle(repoDir, base))}\n`);
      return;
    }
    case "screenshots": {
      const dir = flag("--dir") ?? "/workspace/.screenshots";
      const raw = rest[0] ?? "{}";
      const input = JSON.parse(raw) as ScreenshotsInput;
      process.stdout.write(`${JSON.stringify(readScreenshots(dir, input.turnId, input.claims))}\n`);
      return;
    }
    case "exec-command": {
      const repoDir = flag("--repo") ?? "/workspace/repo";
      const command = flag("--cmd") ?? rest[0] ?? "";
      const timeoutMs = Number.parseInt(flag("--timeout-ms") ?? "120000", 10) || 120_000;
      const result = await runBoundedCommand(repoDir, command, { timeoutMs });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return;
    }
    default:
      throw new Error(`unknown driver command: ${String(cmd)}`);
  }
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
