import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { COMMAND_OUTPUT_MAX_BYTES } from "@factory/events";
import type { ChangesBundle, DiffFile, DiffView, FileView, ScreenshotReadout, TreeEntry, TreeView } from "../protocol.js";
import { scrubSecrets } from "./log.js";

const MAX_FILE_BYTES = 128 * 1024;
const MAX_PATCH_CHARS = 64 * 1024;
const MAX_TREE_ENTRIES = 2_000;

export function sanitizeControlChars(text: string): string {
  // Replace non-printable control chars (except \n, \r, \t) with visible markers.
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code <= 0x08 || (code >= 0x0b && code <= 0x0c) || (code >= 0x0e && code <= 0x1f) || code === 0x7f)) {
      out += `\\x${code.toString(16).padStart(2, "0")}`;
    } else {
      out += text[i];
    }
  }
  return out;
}

function git(repoDir: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: repoDir,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
}

export function readDiffView(repoDir: string, baseRef = "HEAD"): DiffView {
  let baseSha = baseRef;
  try {
    baseSha = git(repoDir, ["rev-parse", baseRef]).trim();
  } catch {
    baseSha = "HEAD";
  }
  let headSha = baseSha;
  try {
    headSha = git(repoDir, ["rev-parse", "HEAD"]).trim();
  } catch {
    headSha = baseSha;
  }

  const nameStatusRaw = git(repoDir, ["diff", "--name-status", baseSha]).trim();
  const lines = nameStatusRaw ? nameStatusRaw.split("\n") : [];
  const files: DiffFile[] = [];
  let omitted = 0;

  for (const line of lines) {
    if (files.length >= 60) {
      omitted++;
      continue;
    }
    const [statusCode, filePath] = line.split("\t");
    if (!statusCode || !filePath) continue;
    let patch = "";
    try {
      patch = git(repoDir, ["diff", "--unified=3", baseSha, "--", filePath]);
    } catch {
      patch = "";
    }
    let additions = 0;
    let deletions = 0;
    for (const pl of patch.split("\n")) {
      if (pl.startsWith("+") && !pl.startsWith("+++")) additions++;
      else if (pl.startsWith("-") && !pl.startsWith("---")) deletions++;
    }
    files.push({
      path: filePath,
      status: statusCode.startsWith("A")
        ? "added"
        : statusCode.startsWith("D")
          ? "deleted"
          : statusCode.startsWith("R")
            ? "renamed"
            : "modified",
      additions,
      deletions,
      patch: scrubSecrets(sanitizeControlChars(patch.slice(0, MAX_PATCH_CHARS)), []),
    });
  }

  // Include untracked files as added entries.
  const untrackedRaw = git(repoDir, ["ls-files", "--others", "--exclude-standard"]).trim();
  if (untrackedRaw) {
    for (const rel of untrackedRaw.split("\n")) {
      if (!rel) continue;
      if (files.length >= 60) {
        omitted++;
        continue;
      }
      const abs = path.join(repoDir, rel);
      if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
      const content = fs.readFileSync(abs, "utf8").slice(0, MAX_PATCH_CHARS);
      const bodyLines = content.split("\n").map((l) => `+${l}`);
      files.push({
        path: rel,
        status: "added",
        additions: bodyLines.length,
        deletions: 0,
        patch: scrubSecrets(
          sanitizeControlChars(`--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${bodyLines.length} @@\n${bodyLines.join("\n")}`),
          [],
        ),
      });
    }
  }

  return { base: baseSha, head: headSha, files, omitted };
}

export function readTreeView(repoDir: string): TreeView {
  const entries: TreeEntry[] = [];
  let truncated = false;

  const walk = (dir: string, relPrefix: string) => {
    if (truncated) return;
    const dirents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirents) {
      if (d.name === ".git" || d.name === "node_modules") continue;
      if (entries.length >= MAX_TREE_ENTRIES) {
        truncated = true;
        return;
      }
      const rel = relPrefix ? `${relPrefix}/${d.name}` : d.name;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        entries.push({ path: rel, kind: "dir", size: 0 });
        walk(full, rel);
      } else if (d.isFile()) {
        entries.push({ path: rel, kind: "file", size: fs.statSync(full).size });
      }
    }
  };

  walk(repoDir, "");
  return { entries, truncated };
}

export function readFileView(repoDir: string, relPath: string): FileView {
  const safe = path.resolve(repoDir, relPath);
  const root = path.resolve(repoDir);
  if (!safe.startsWith(`${root}${path.sep}`)) {
    throw new Error("path escapes repository root");
  }
  const buf = fs.readFileSync(safe);
  const binary = buf.subarray(0, 8192).includes(0);
  if (binary) {
    return { path: relPath, content: "", truncated: false, binary: true };
  }
  const truncated = buf.byteLength > MAX_FILE_BYTES;
  const text = buf.subarray(0, MAX_FILE_BYTES).toString("utf8");
  return {
    path: relPath,
    content: scrubSecrets(sanitizeControlChars(text), []),
    truncated,
    binary: false,
  };
}

export function readChangesBundle(repoDir: string, baseRef = "HEAD"): ChangesBundle {
  const baseSha = git(repoDir, ["rev-parse", baseRef]).trim();
  const headSha = git(repoDir, ["rev-parse", "HEAD"]).trim();
  const statusRaw = git(repoDir, ["status", "--porcelain=v1", "-uall"]).trim();
  const lines = statusRaw ? statusRaw.split("\n") : [];
  const changes: ChangesBundle["changes"] = [];
  let truncated = false;

  for (const line of lines) {
    if (changes.length >= 200) {
      truncated = true;
      break;
    }
    const xy = line.slice(0, 2);
    const rel = line.slice(3).trim();
    if (!rel) continue;
    if (xy.includes("D")) {
      changes.push({ path: rel, mode: "deleted" });
      continue;
    }
    const full = path.join(repoDir, rel);
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) continue;
    const mode = (fs.statSync(full).mode & 0o111) !== 0 ? "100755" : "100644";
    const data = fs.readFileSync(full);
    changes.push({ path: rel, mode, contentBase64: data.toString("base64") });
  }

  return { baseSha, headSha, changes, truncated };
}

export function readScreenshots(
  screenshotsDir: string,
  turnId: string,
  claims: ReadonlyArray<{ name: string; caption: string }>,
): ScreenshotReadout[] {
  const dir = path.join(screenshotsDir, turnId.replace(/[^a-zA-Z0-9_.-]/g, "_"));
  return claims.map((c) => {
    const safeName = path.basename(c.name);
    const full = path.join(dir, safeName);
    try {
      if (!fs.existsSync(full)) {
        return { name: safeName, caption: c.caption, dataBase64: null, error: "missing" };
      }
      const bytes = fs.readFileSync(full);
      return { name: safeName, caption: c.caption, dataBase64: bytes.toString("base64") };
    } catch (err) {
      return { name: safeName, caption: c.caption, dataBase64: null, error: String(err) };
    }
  });
}

export async function runBoundedCommand(
  repoDir: string,
  command: string,
  opts: { timeoutMs?: number; secretsToScrub?: readonly string[] } = {},
): Promise<{ exitCode: number | null; output: string; timedOut: boolean }> {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", command], {
      cwd: repoDir,
      env: {
        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        HOME: process.env.HOME ?? "/home/runner",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let timedOut = false;
    const append = (chunk: Buffer) => {
      if (output.length < COMMAND_OUTPUT_MAX_BYTES) {
        output += chunk.toString("utf8");
        if (output.length > COMMAND_OUTPUT_MAX_BYTES) {
          output = output.slice(0, COMMAND_OUTPUT_MAX_BYTES);
        }
      }
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.on("close", (code) => {
      clearTimeout(timer);
      const clean = scrubSecrets(sanitizeControlChars(output), opts.secretsToScrub ?? []);
      resolve({ exitCode: code, output: clean, timedOut });
    });
  });
}
