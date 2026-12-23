import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type SandboxId, SnapshotId } from "@factory/core";
import {
  execWithCapture,
  type ExecResult,
  type ExecStreamOptions,
  type ProviderCapacity,
  type SandboxCreateSpec,
  type SandboxInfo,
  type SandboxProvider,
  type SandboxRole,
  type SandboxStatus,
  type SnapshotInfo,
} from "@factory/sandbox";

interface LocalEntry {
  info: SandboxInfo;
  rootDir: string;
}

/**
 * Host-directory SandboxProvider used for deterministic integration & crash tests
 * without requiring Docker daemon access. Runs commands inside an isolated temp dir.
 */
export class LocalSandboxProvider implements SandboxProvider {
  public readonly kind = "local";
  public readonly baseDir: string;
  private readonly sandboxes = new Map<string, LocalEntry>();
  private readonly snapshots = new Map<string, SnapshotInfo>();

  constructor(baseDir?: string) {
    this.baseDir = baseDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "factory-local-sb-"));
    fs.mkdirSync(this.baseDir, { recursive: true });
  }

  pathsFor(id: SandboxId): { workspaceDir: string; repoDir: string; turnsDir: string; screenshotsDir: string; binDir: string; driverBin: string; reportMcpBin: string } {
    const entry = this.sandboxes.get(id);
    const root = entry ? entry.rootDir : path.join(this.baseDir, id.replace(/[^a-zA-Z0-9_.-]/g, "_"));
    return {
      workspaceDir: path.join(root, "workspace"),
      repoDir: path.join(root, "workspace", "repo"),
      turnsDir: path.join(root, "workspace", ".factory-turns"),
      screenshotsDir: path.join(root, "workspace", ".screenshots"),
      binDir: path.join(root, "bin"),
      driverBin: path.join(root, "bin", "driver.mjs"),
      reportMcpBin: path.join(root, "bin", "report-mcp.mjs"),
    };
  }

  async create(spec: SandboxCreateSpec): Promise<SandboxInfo> {
    const rootDir = path.join(this.baseDir, spec.id.replace(/[^a-zA-Z0-9_.-]/g, "_"));
    fs.mkdirSync(path.join(rootDir, "workspace", "repo"), { recursive: true });
    fs.mkdirSync(path.join(rootDir, "bin"), { recursive: true });
    const info: SandboxInfo = {
      id: spec.id,
      name: spec.name,
      role: spec.role,
      status: "running",
      image: spec.source.kind === "base-image" ? spec.source.image : spec.source.snapshotId,
      createdAtMs: Date.now(),
    };
    this.sandboxes.set(spec.id, { info, rootDir });
    return info;
  }

  async get(id: SandboxId): Promise<SandboxInfo | null> {
    return this.sandboxes.get(id)?.info ?? null;
  }

  async list(filter: { role?: SandboxRole; status?: readonly SandboxStatus[] } = {}): Promise<SandboxInfo[]> {
    const allowed = filter.status ? new Set(filter.status) : null;
    return [...this.sandboxes.values()]
      .map((e) => e.info)
      .filter((i) => (!filter.role || i.role === filter.role) && (!allowed || allowed.has(i.status)));
  }

  async suspend(id: SandboxId): Promise<void> {
    const entry = this.sandboxes.get(id);
    if (entry && entry.info.status !== "terminated") {
      entry.info = { ...entry.info, status: "suspended" };
    }
  }

  async resume(id: SandboxId): Promise<void> {
    const entry = this.sandboxes.get(id);
    if (entry && entry.info.status === "suspended") {
      entry.info = { ...entry.info, status: "running" };
    }
  }

  async terminate(id: SandboxId): Promise<void> {
    const entry = this.sandboxes.get(id);
    if (!entry) return;
    entry.info = { ...entry.info, status: "terminated" };
    fs.rmSync(entry.rootDir, { recursive: true, force: true });
  }

  async execStream(id: SandboxId, command: string, opts: ExecStreamOptions = {}): Promise<number> {
    const entry = this.sandboxes.get(id);
    if (!entry) throw new Error(`sandbox ${id} not found`);
    if (entry.info.status !== "running") throw new Error(`sandbox ${id} is ${entry.info.status}`);

    return new Promise((resolve, reject) => {
      const child = spawn("sh", ["-c", command], {
        cwd: opts.cwd ?? path.join(entry.rootDir, "workspace"),
        env: { ...process.env, ...opts.env },
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout.on("data", (chunk: Buffer) => opts.onData?.("stdout", chunk.toString("utf8")));
      child.stderr.on("data", (chunk: Buffer) => opts.onData?.("stderr", chunk.toString("utf8")));

      const timer = opts.timeoutMs
        ? setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs)
        : undefined;
      if (opts.signal) {
        opts.signal.addEventListener("abort", () => {
          child.kill("SIGTERM");
        }, { once: true });
      }
      child.on("error", (err) => {
        if (timer) clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code) => {
        if (timer) clearTimeout(timer);
        resolve(code ?? 0);
      });
    });
  }

  async exec(id: SandboxId, command: string, opts: ExecStreamOptions = {}): Promise<ExecResult> {
    return execWithCapture(this, id, command, opts);
  }

  async writeFile(id: SandboxId, filePath: string, data: string | Uint8Array): Promise<void> {
    const entry = this.sandboxes.get(id);
    if (!entry) throw new Error(`sandbox ${id} not found`);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, data);
  }

  async readFile(id: SandboxId, filePath: string): Promise<Uint8Array> {
    const entry = this.sandboxes.get(id);
    if (!entry) throw new Error(`sandbox ${id} not found`);
    return fs.readFileSync(filePath);
  }

  async snapshot(_id: SandboxId, opts: { name: string }): Promise<SnapshotInfo> {
    const snap: SnapshotInfo = { id: SnapshotId.parse(opts.name), name: opts.name, status: "ready", sizeBytes: 1024 };
    this.snapshots.set(snap.id, snap);
    return snap;
  }

  async getSnapshot(id: SnapshotId): Promise<SnapshotInfo | null> {
    return this.snapshots.get(id) ?? null;
  }

  async deleteSnapshot(id: SnapshotId): Promise<void> {
    this.snapshots.delete(id);
  }

  async capacity(): Promise<ProviderCapacity> {
    const all = [...this.sandboxes.values()].map((e) => e.info);
    return {
      activeCount: all.filter((s) => s.status === "running").length,
      stoppedCount: all.filter((s) => s.status === "suspended").length,
      maxConcurrent: 10,
      diskFreePct: 80,
      diskFreeBytes: 80_000_000_000,
      diskTotalBytes: 100_000_000_000,
    };
  }

  cleanupAll(): void {
    fs.rmSync(this.baseDir, { recursive: true, force: true });
  }
}
