import crypto from "node:crypto";
import { ChatRegistry as DefaultChatRegistry, TeamsChatAdapter, type ChatRegistry, type TeamsConfig } from "@factory/chat";
import type { SandboxId } from "@factory/core";
import {
  keyRingFromEnv,
  openDatabase,
  openSealed,
  setOnCommitHook,
  type FactoryDb,
  type KeyRing,
} from "@factory/db";
import { DriverHost, type DriverHostOptions } from "@factory/driver/host";
import { GitHubAppAdapter, type GitHostAdapter } from "@factory/git-host";
import { SqliteTaskQueue } from "@factory/queue";
import { DockerSandboxProvider, type SandboxProvider } from "@factory/sandbox";
import { DashboardSourceAdapter, GitHubIssuesSourceAdapter, SourceRegistry } from "@factory/sources";

export interface WorkerDeps {
  fdb: FactoryDb;
  queue: SqliteTaskQueue;
  sandboxes: SandboxProvider;
  gitHost: GitHostAdapter | null;
  sources: SourceRegistry;
  chat: ChatRegistry;
  keyRing: KeyRing;
  publicUrl: string;
  minDiskFreePct: number;
  baseImageRef: string;
  archiveAfterDays: number;
  retentionDays: number;
  driverHostFor: (sandboxId: SandboxId) => DriverHost;
  driverOptsFor?: (sandboxId: SandboxId) => DriverHostOptions;
  notifyWebEvents: () => void;
  turnCommandOverride?: (harness: string) => { command: string; args: string[] } | undefined;
}

export function loadConfiguredGitHub(fdb: FactoryDb, ring: KeyRing): GitHubAppAdapter | null {
  const row = fdb.sqlite.prepare("SELECT * FROM github_app WHERE id = 'default'").get() as
    | {
        app_id: number;
        installation_id: number | null;
        sealed_secrets: string;
      }
    | undefined;
  if (!row || !row.installation_id) return null;
  try {
    const secrets = JSON.parse(openSealed(ring, "github_app.sealed_secrets", row.sealed_secrets)) as {
      privateKeyPem: string;
      webhookSecret?: string;
    };
    return new GitHubAppAdapter({
      appId: row.app_id,
      installationId: row.installation_id,
      privateKeyPem: secrets.privateKeyPem,
      webhookSecret: secrets.webhookSecret,
    });
  } catch {
    return null;
  }
}

export function loadConfiguredTeams(fdb: FactoryDb, ring: KeyRing): TeamsChatAdapter {
  const row = fdb.sqlite.prepare("SELECT * FROM chat_connections WHERE kind = 'teams' AND enabled = 1").get() as
    | { mode: "outbound_webhook" | "bot"; config_json: string; sealed_secrets: string }
    | undefined;
  if (!row) return new TeamsChatAdapter(null);
  try {
    const cfg = JSON.parse(row.config_json) as Partial<TeamsConfig>;
    const secrets = JSON.parse(openSealed(ring, "chat_connections:teams", row.sealed_secrets)) as Partial<TeamsConfig>;
    return new TeamsChatAdapter({
      mode: row.mode,
      ...cfg,
      ...secrets,
    });
  } catch {
    return new TeamsChatAdapter(null);
  }
}

export function createDefaultWorkerDeps(env: Record<string, string | undefined> = process.env): WorkerDeps {
  const dbPath = env.DATABASE_PATH ?? "/data/factory.db";
  const fdb = openDatabase(dbPath);
  const keyRing = keyRingFromEnv({
    FACTORY_ENCRYPTION_KEY:
      env.FACTORY_ENCRYPTION_KEY || crypto.createHash("sha256").update("dev-fallback-key").digest("hex"),
    FACTORY_ENCRYPTION_KEY_PREVIOUS: env.FACTORY_ENCRYPTION_KEY_PREVIOUS,
  });
  const rpcSecret = env.INTERNAL_RPC_SECRET ?? "";
  const webInternalUrl = (env.WEB_INTERNAL_URL ?? "http://web:3000").replace(/\/+$/, "");

  const notifyWebEvents = () => {
    void fetch(`${webInternalUrl}/api/internal/events-ping`, {
      method: "POST",
      headers: rpcSecret ? { authorization: `Bearer ${rpcSecret}` } : {},
    }).catch(() => {});
  };

  setOnCommitHook(() => notifyWebEvents());

  const queue = new SqliteTaskQueue(fdb);
  const sandboxes = new DockerSandboxProvider();
  const gitHost = loadConfiguredGitHub(fdb, keyRing);
  const sources = new SourceRegistry()
    .register(new DashboardSourceAdapter())
    .register(new GitHubIssuesSourceAdapter(gitHost));
  const chat = new DefaultChatRegistry().register(loadConfiguredTeams(fdb, keyRing));

  return {
    fdb,
    queue,
    sandboxes,
    gitHost,
    sources,
    chat,
    keyRing,
    publicUrl: (env.FACTORY_PUBLIC_URL ?? "http://localhost:3000").replace(/\/+$/, ""),
    minDiskFreePct: Number(env.FACTORY_MIN_DISK_FREE_PCT ?? 15) || 15,
    baseImageRef: env.FACTORY_BASE_IMAGE ?? "node:26-bookworm-slim",
    archiveAfterDays: Number(env.FACTORY_ARCHIVE_AFTER_DAYS ?? 7) || 7,
    retentionDays: Number(env.FACTORY_RETENTION_DAYS ?? 90) || 90,
    driverHostFor: (sandboxId: SandboxId) => new DriverHost(sandboxes, sandboxId),
    notifyWebEvents,
  };
}
