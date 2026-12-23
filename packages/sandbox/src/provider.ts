import type { SandboxId, SnapshotId } from "@factory/core";

export const SANDBOX_STATUSES = [
  "creating",
  "running",
  "suspended",
  "errored",
  "terminated",
] as const;
export type SandboxStatus = (typeof SANDBOX_STATUSES)[number];

export type SandboxRole = "job" | "checks" | "builder" | "login";

export interface SandboxCreateSpec {
  id: SandboxId;
  name: string;
  role: SandboxRole;
  source: { kind: "base-image"; image: string } | { kind: "snapshot"; snapshotId: SnapshotId };
  env?: Record<string, string>;
  resources?: { cpuCores?: number; memoryMb?: number; pidsLimit?: number };
}

export interface SandboxInfo {
  id: SandboxId;
  name: string;
  role: SandboxRole;
  status: SandboxStatus;
  image: string;
  createdAtMs: number;
}

export interface SnapshotInfo {
  id: SnapshotId;
  name: string;
  status: "ready" | "creating" | "failed" | "gone";
  sizeBytes?: number;
}

export interface ExecStreamOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  cwd?: string;
  env?: Record<string, string>;
  user?: string;
  onData?: (stream: "stdout" | "stderr", chunk: string) => void;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface ProviderCapacity {
  activeCount: number;
  stoppedCount: number;
  maxConcurrent: number;
  diskFreePct: number | null;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
}

export interface SandboxProvider {
  readonly kind: string;
  create(spec: SandboxCreateSpec): Promise<SandboxInfo>;
  get(id: SandboxId): Promise<SandboxInfo | null>;
  list(filter?: { role?: SandboxRole; status?: readonly SandboxStatus[] }): Promise<SandboxInfo[]>;
  suspend(id: SandboxId): Promise<void>;
  resume(id: SandboxId): Promise<void>;
  terminate(id: SandboxId): Promise<void>;
  execStream(id: SandboxId, command: string, opts?: ExecStreamOptions): Promise<number>;
  exec(id: SandboxId, command: string, opts?: ExecStreamOptions): Promise<ExecResult>;
  writeFile(id: SandboxId, filePath: string, data: string | Uint8Array): Promise<void>;
  readFile(id: SandboxId, filePath: string): Promise<Uint8Array>;
  snapshot(id: SandboxId, opts: { name: string }): Promise<SnapshotInfo>;
  getSnapshot(id: SnapshotId): Promise<SnapshotInfo | null>;
  deleteSnapshot(id: SnapshotId): Promise<void>;
  capacity(): Promise<ProviderCapacity>;
}

export class SandboxRegistry {
  private readonly providers = new Map<string, SandboxProvider>();

  register(provider: SandboxProvider): this {
    this.providers.set(provider.kind, provider);
    return this;
  }

  get(kind: string): SandboxProvider {
    const p = this.providers.get(kind);
    if (!p) throw new Error(`no SandboxProvider registered for kind "${kind}"`);
    return p;
  }

  list(): string[] {
    return [...this.providers.keys()];
  }
}

export async function execWithCapture(
  provider: SandboxProvider,
  id: SandboxId,
  command: string,
  opts: ExecStreamOptions = {},
  maxTailChars = 256 * 1024,
): Promise<ExecResult> {
  let stdout = "";
  let stderr = "";
  const exitCode = await provider.execStream(id, command, {
    ...opts,
    onData: (stream, chunk) => {
      if (stream === "stdout") stdout = (stdout + chunk).slice(-maxTailChars);
      else stderr = (stderr + chunk).slice(-maxTailChars);
      opts.onData?.(stream, chunk);
    },
  });
  return { exitCode, stdout, stderr };
}
