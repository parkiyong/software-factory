import fs from "node:fs";
import path from "node:path";
import { SandboxId, SnapshotId } from "@factory/core";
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
} from "../provider.js";
import {
  buildSingleFileTar,
  DockerApiError,
  DockerHttpClient,
  extractSingleFileTar,
  type DockerConnectionConfig,
} from "./http.js";

const LABEL_MANAGED = "factory.managed";
const LABEL_ID = "factory.sandbox_id";
const LABEL_ROLE = "factory.role";

interface DockerContainerListItem {
  Id: string;
  Names: string[];
  Image: string;
  State: string;
  Created: number;
  Labels: Record<string, string>;
}

interface DockerContainerInspect {
  Id: string;
  Name: string;
  Created: string;
  Config: { Image: string; Labels: Record<string, string> };
  State: { Status: string; Running: boolean };
}

function mapDockerState(state: string): SandboxStatus {
  switch (state.toLowerCase()) {
    case "created":
      return "creating";
    case "running":
    case "restarting":
      return "running";
    case "paused":
    case "exited":
      return "suspended";
    case "dead":
      return "errored";
    default:
      return "terminated";
  }
}

export interface DockerProviderOptions {
  connection?: DockerConnectionConfig;
  runtime?: string | undefined;
  defaultCpuCores?: number;
  defaultMemoryMb?: number;
  defaultPidsLimit?: number;
  maxConcurrent?: number;
  diskProbePath?: string;
}

export class DockerSandboxProvider implements SandboxProvider {
  public readonly kind = "docker";
  private readonly client: DockerHttpClient;
  private readonly runtime: string | undefined;
  private readonly defaultCpuCores: number;
  private readonly defaultMemoryMb: number;
  private readonly defaultPidsLimit: number;
  private readonly maxConcurrent: number;
  private readonly diskProbePath: string;

  constructor(opts: DockerProviderOptions = {}) {
    this.client = new DockerHttpClient(opts.connection);
    this.runtime = opts.runtime || process.env.SANDBOX_DOCKER_RUNTIME || undefined;
    this.defaultCpuCores = opts.defaultCpuCores ?? (Number(process.env.SANDBOX_CPU_CORES ?? 2) || 2);
    this.defaultMemoryMb = opts.defaultMemoryMb ?? (Number(process.env.SANDBOX_MEMORY_MB ?? 4096) || 4096);
    this.defaultPidsLimit = opts.defaultPidsLimit ?? (Number(process.env.SANDBOX_PIDS_LIMIT ?? 512) || 512);
    this.maxConcurrent = opts.maxConcurrent ?? (Number(process.env.FACTORY_MAX_CONCURRENT_JOBS ?? 4) || 4);
    this.diskProbePath = opts.diskProbePath ?? "/";
  }

  private containerName(id: SandboxId): string {
    return `factory-sb-${id.replace(/[^a-zA-Z0-9_.-]/g, "-")}`;
  }

  async create(spec: SandboxCreateSpec): Promise<SandboxInfo> {
    const image = spec.source.kind === "base-image" ? spec.source.image : spec.source.snapshotId;
    const cpuCores = spec.resources?.cpuCores ?? this.defaultCpuCores;
    const memoryMb = spec.resources?.memoryMb ?? this.defaultMemoryMb;
    const pidsLimit = spec.resources?.pidsLimit ?? this.defaultPidsLimit;

    const env = spec.env
      ? Object.entries(spec.env).map(([k, v]) => `${k}=${v}`)
      : [];

    const hostConfig: Record<string, unknown> = {
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges:true"],
      NanoCpus: Math.round(cpuCores * 1_000_000_000),
      Memory: memoryMb * 1024 * 1024,
      PidsLimit: pidsLimit,
      AutoRemove: false,
    };
    if (this.runtime) {
      hostConfig.Runtime = this.runtime;
    }

    const name = this.containerName(spec.id);
    const created = await this.client.json<{ Id: string }>(
      "POST",
      `/containers/create?name=${encodeURIComponent(name)}`,
      {
        Image: image,
        Cmd: ["sleep", "infinity"],
        Env: env,
        Labels: {
          [LABEL_MANAGED]: "true",
          [LABEL_ID]: spec.id,
          [LABEL_ROLE]: spec.role,
          "factory.name": spec.name,
        },
        HostConfig: hostConfig,
      },
    );

    await this.client.request("POST", `/containers/${encodeURIComponent(created.Id)}/start`);
    return {
      id: spec.id,
      name: spec.name,
      role: spec.role,
      status: "running",
      image,
      createdAtMs: Date.now(),
    };
  }

  async get(id: SandboxId): Promise<SandboxInfo | null> {
    try {
      const info = await this.client.json<DockerContainerInspect>(
        "GET",
        `/containers/${encodeURIComponent(this.containerName(id))}/json`,
      );
      return {
        id: SandboxId.parse(info.Config.Labels[LABEL_ID] ?? id),
        name: info.Config.Labels["factory.name"] ?? info.Name.replace(/^\//, ""),
        role: (info.Config.Labels[LABEL_ROLE] as SandboxRole) ?? "job",
        status: mapDockerState(info.State.Status),
        image: info.Config.Image,
        createdAtMs: Date.parse(info.Created) || Date.now(),
      };
    } catch (err) {
      if (err instanceof DockerApiError && err.statusCode === 404) return null;
      throw err;
    }
  }

  async list(filter: { role?: SandboxRole; status?: readonly SandboxStatus[] } = {}): Promise<SandboxInfo[]> {
    const labelFilters = [`${LABEL_MANAGED}=true`];
    if (filter.role) labelFilters.push(`${LABEL_ROLE}=${filter.role}`);
    const query = new URLSearchParams({
      all: "true",
      filters: JSON.stringify({ label: labelFilters }),
    });
    const rows = await this.client.json<DockerContainerListItem[]>("GET", `/containers/json?${query.toString()}`);
    const mapped = rows.map((row): SandboxInfo => ({
      id: SandboxId.parse(row.Labels[LABEL_ID] ?? row.Id),
      name: row.Labels["factory.name"] ?? (row.Names[0] ?? row.Id).replace(/^\//, ""),
      role: (row.Labels[LABEL_ROLE] as SandboxRole) ?? "job",
      status: mapDockerState(row.State),
      image: row.Image,
      createdAtMs: row.Created * 1000,
    }));
    if (!filter.status || filter.status.length === 0) return mapped;
    const allowed = new Set(filter.status);
    return mapped.filter((s) => allowed.has(s.status));
  }

  async suspend(id: SandboxId): Promise<void> {
    try {
      await this.client.request(
        "POST",
        `/containers/${encodeURIComponent(this.containerName(id))}/stop?t=5`,
      );
    } catch (err) {
      if (err instanceof DockerApiError && (err.statusCode === 304 || err.statusCode === 404)) return;
      throw err;
    }
  }

  async resume(id: SandboxId): Promise<void> {
    try {
      await this.client.request(
        "POST",
        `/containers/${encodeURIComponent(this.containerName(id))}/start`,
      );
    } catch (err) {
      if (err instanceof DockerApiError && err.statusCode === 304) return;
      throw err;
    }
  }

  async terminate(id: SandboxId): Promise<void> {
    try {
      await this.client.request(
        "DELETE",
        `/containers/${encodeURIComponent(this.containerName(id))}?force=true&v=true`,
      );
    } catch (err) {
      if (err instanceof DockerApiError && err.statusCode === 404) return;
      throw err;
    }
  }

  async execStream(id: SandboxId, command: string, opts: ExecStreamOptions = {}): Promise<number> {
    const body: Record<string, unknown> = {
      AttachStdout: true,
      AttachStderr: true,
      Cmd: ["sh", "-c", command],
    };
    if (opts.cwd) body.WorkingDir = opts.cwd;
    if (opts.user) body.User = opts.user;
    if (opts.env) body.Env = Object.entries(opts.env).map(([k, v]) => `${k}=${v}`);

    const created = await this.client.json<{ Id: string }>(
      "POST",
      `/containers/${encodeURIComponent(this.containerName(id))}/exec`,
      body,
      { signal: opts.signal },
    );

    await this.client.streamExec(
      created.Id,
      (stream, text) => opts.onData?.(stream, text),
      { signal: opts.signal, timeoutMs: opts.timeoutMs ?? 15 * 60_000 },
    );

    const inspected = await this.client.json<{ ExitCode: number | null }>(
      "GET",
      `/exec/${encodeURIComponent(created.Id)}/json`,
    );
    return inspected.ExitCode ?? 0;
  }

  async exec(id: SandboxId, command: string, opts: ExecStreamOptions = {}): Promise<ExecResult> {
    return execWithCapture(this, id, command, opts);
  }

  async writeFile(id: SandboxId, filePath: string, data: string | Uint8Array): Promise<void> {
    const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    const dir = path.posix.dirname(filePath);
    const tar = buildSingleFileTar(filePath, bytes, 0o644);
    await this.client.request(
      "PUT",
      `/containers/${encodeURIComponent(this.containerName(id))}/archive?path=${encodeURIComponent(dir)}`,
      { body: tar, contentType: "application/x-tar", timeoutMs: 60_000 },
    );
  }

  async readFile(id: SandboxId, filePath: string): Promise<Uint8Array> {
    const res = await this.client.request(
      "GET",
      `/containers/${encodeURIComponent(this.containerName(id))}/archive?path=${encodeURIComponent(filePath)}`,
      { timeoutMs: 60_000 },
    );
    return extractSingleFileTar(res.body);
  }

  async snapshot(id: SandboxId, opts: { name: string }): Promise<SnapshotInfo> {
    const [repo, tag = "latest"] = opts.name.split(":");
    if (!repo) throw new Error(`invalid snapshot image name: ${opts.name}`);
    const query = new URLSearchParams({
      container: this.containerName(id),
      repo,
      tag,
      pause: "true",
    });
    await this.client.json<{ Id: string }>("POST", `/commit?${query.toString()}`, undefined, {
      timeoutMs: 10 * 60_000,
    });
    return {
      id: SnapshotId.parse(opts.name),
      name: opts.name,
      status: "ready",
    };
  }

  async getSnapshot(id: SnapshotId): Promise<SnapshotInfo | null> {
    try {
      const info = await this.client.json<{ Id: string; Size: number }>(
        "GET",
        `/images/${encodeURIComponent(id)}/json`,
      );
      return {
        id,
        name: id,
        status: "ready",
        sizeBytes: info.Size,
      };
    } catch (err) {
      if (err instanceof DockerApiError && err.statusCode === 404) return null;
      throw err;
    }
  }

  async deleteSnapshot(id: SnapshotId): Promise<void> {
    try {
      await this.client.request("DELETE", `/images/${encodeURIComponent(id)}?force=false`);
    } catch (err) {
      if (err instanceof DockerApiError && err.statusCode === 404) return;
      throw err;
    }
  }

  async capacity(): Promise<ProviderCapacity> {
    const containers = await this.list();
    let activeCount = 0;
    let stoppedCount = 0;
    for (const c of containers) {
      if (c.status === "running" || c.status === "creating") activeCount++;
      else if (c.status === "suspended") stoppedCount++;
    }

    let diskFreePct: number | null = null;
    let diskFreeBytes: number | null = null;
    let diskTotalBytes: number | null = null;
    try {
      const stats = fs.statfsSync(this.diskProbePath);
      const total = stats.blocks * stats.bsize;
      const free = stats.bavail * stats.bsize;
      if (total > 0) {
        diskTotalBytes = total;
        diskFreeBytes = free;
        diskFreePct = (free / total) * 100;
      }
    } catch {
      // Leave null when filesystem stats are unavailable.
    }

    return {
      activeCount,
      stoppedCount,
      maxConcurrent: this.maxConcurrent,
      diskFreePct,
      diskFreeBytes,
      diskTotalBytes,
    };
  }
}
