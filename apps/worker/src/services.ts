import crypto from "node:crypto";
import { ChatRegistry as DefaultChatRegistry, TeamsChatAdapter, type ChatRegistry, type TeamsConfig } from "@factory/chat";
import type { SandboxId } from "@factory/core";
import {
  keyRingFromEnv,
  openDatabase,
  openSealed,
  type FactoryDb,
  type KeyRing,
} from "@factory/db";
import { DriverHost, type DriverHostOptions } from "@factory/driver/host";
import { GitHubAppAdapter, type GitHostAdapter } from "@factory/git-host";
import { DockerSandboxProvider, type SandboxProvider } from "@factory/sandbox";
import { DashboardSourceAdapter, GitHubIssuesSourceAdapter, SourceRegistry } from "@factory/sources";
import {
  createHatchetClient,
  HatchetWorkflowClient,
  type HatchetClient,
  type WorkflowClient,
} from "@factory/workflows";

export interface WorkerDeps {
  fdb: FactoryDb;
  hatchet: HatchetClient;
  workflows: WorkflowClient;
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
  turnCommandOverride?: (harness: string) => { command: string; args: string[] } | undefined;
}

export async function loadConfiguredGitHub(fdb: FactoryDb, ring: KeyRing): Promise<GitHubAppAdapter | null> {
  const row = await fdb.queryOne<{
    app_id: number | string;
    installation_id: number | string | null;
    sealed_secrets: string;
  }>("SELECT app_id, installation_id, sealed_secrets FROM github_app WHERE id = 'default'");
  if (!row || !row.installation_id) return null;
  try {
    const secrets = JSON.parse(openSealed(ring, "github_app:default", row.sealed_secrets)) as {
      privateKeyPem: string;
      webhookSecret?: string;
    };
    return new GitHubAppAdapter({
      appId: Number(row.app_id),
      installationId: Number(row.installation_id),
      privateKeyPem: secrets.privateKeyPem,
      webhookSecret: secrets.webhookSecret,
    });
  } catch {
    try {
      // Backwards-compatible AAD fallback in case row was sealed with legacy AAD.
      const secrets = JSON.parse(openSealed(ring, "github_app.sealed_secrets", row.sealed_secrets)) as {
        privateKeyPem: string;
        webhookSecret?: string;
      };
      return new GitHubAppAdapter({
        appId: Number(row.app_id),
        installationId: Number(row.installation_id),
        privateKeyPem: secrets.privateKeyPem,
        webhookSecret: secrets.webhookSecret,
      });
    } catch {
      return null;
    }
  }
}

export async function loadConfiguredTeams(fdb: FactoryDb, ring: KeyRing): Promise<TeamsChatAdapter> {
  const row = await fdb.queryOne<{
    mode: "outbound_webhook" | "bot";
    config_json: string;
    sealed_secrets: string;
  }>("SELECT mode, config_json, sealed_secrets FROM chat_connections WHERE kind = 'teams' AND enabled = TRUE");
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

export async function createDefaultWorkerDeps(
  env: Record<string, string | undefined> = process.env,
): Promise<WorkerDeps> {
  const databaseUrl = env.DATABASE_URL ?? "postgresql://factory:factory@postgres:5432/factory";
  const fdb = openDatabase(databaseUrl);
  const keyRing = keyRingFromEnv({
    FACTORY_ENCRYPTION_KEY:
      env.FACTORY_ENCRYPTION_KEY || crypto.createHash("sha256").update("dev-fallback-key").digest("hex"),
    FACTORY_ENCRYPTION_KEY_PREVIOUS: env.FACTORY_ENCRYPTION_KEY_PREVIOUS,
  });

  const hatchet = createHatchetClient(env);
  const workflows = new HatchetWorkflowClient(hatchet, {
    dashboardUrl: env.HATCHET_DASHBOARD_URL ?? null,
  });

  const sandboxes = new DockerSandboxProvider();
  const gitHost = await loadConfiguredGitHub(fdb, keyRing);
  const sources = new SourceRegistry()
    .register(new DashboardSourceAdapter())
    .register(new GitHubIssuesSourceAdapter(gitHost));
  const chat = new DefaultChatRegistry().register(await loadConfiguredTeams(fdb, keyRing));

  return {
    fdb,
    hatchet,
    workflows,
    sandboxes,
    gitHost,
    sources,
    chat,
    keyRing,
    publicUrl: (env.FACTORY_PUBLIC_URL ?? "http://localhost:3000").replace(/\/+$/, ""),
    minDiskFreePct: Number(env.FACTORY_MIN_DISK_FREE_PCT ?? 15) || 15,
    baseImageRef: env.FACTORY_BASE_IMAGE ?? "node:22-bookworm-slim",
    archiveAfterDays: Number(env.FACTORY_ARCHIVE_AFTER_DAYS ?? 7) || 7,
    retentionDays: Number(env.FACTORY_RETENTION_DAYS ?? 90) || 90,
    driverHostFor: (sandboxId: SandboxId) => new DriverHost(sandboxes, sandboxId),
  };
}
