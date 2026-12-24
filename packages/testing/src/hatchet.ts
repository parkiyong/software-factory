import crypto from "node:crypto";
import type { FactoryDb } from "@factory/db";
import { HatchetWorkflowClient } from "@factory/workflows";
import { HatchetClient } from "@hatchet-dev/typescript-sdk/v1";
import { HatchetEmbeddedClient, type EmbeddedClient } from "@hatchet-dev/typescript-sdk/v1/embedded";

export interface TestHatchetHandle {
  hatchet: HatchetClient;
  workflows: HatchetWorkflowClient;
  namespace: string;
  cleanup(): Promise<void>;
}

/**
 * Connects a real HatchetClient + HatchetWorkflowClient to the Vitest-booted embedded Hatchet
 * engine with a unique per-test namespace for complete isolation across concurrent test files.
 * Falls back to booting a dedicated HatchetEmbeddedClient if invoked outside Vitest globalSetup.
 */
export async function createTestHatchet(prefix = "t"): Promise<TestHatchetHandle> {
  const namespace = `${prefix}_${crypto.randomBytes(4).toString("hex")}_`;
  const token = process.env.TEST_HATCHET_TOKEN;
  const grpcAddress = process.env.TEST_HATCHET_GRPC_ADDRESS;
  const apiUrl = process.env.TEST_HATCHET_API_URL;
  const tenantId = process.env.TEST_HATCHET_TENANT_ID;

  if (token && grpcAddress && apiUrl) {
    const hatchet = HatchetClient.init({
      token,
      tenant_id: tenantId,
      host_port: grpcAddress,
      api_url: apiUrl,
      namespace,
      tls_config: { tls_strategy: "none" },
      log_level: "OFF",
    });
    return {
      hatchet,
      workflows: new HatchetWorkflowClient(hatchet, { dashboardUrl: apiUrl }),
      namespace,
      async cleanup() {
        // Shared sidecar is stopped by hatchet-global-setup.ts teardown.
      },
    };
  }

  const embedded: EmbeddedClient = await HatchetEmbeddedClient.init(
    { startApi: true, runMigrations: true, logLevel: "error" },
    { namespace, log_level: "OFF" },
  );
  return {
    hatchet: embedded,
    workflows: new HatchetWorkflowClient(embedded, { dashboardUrl: null }),
    namespace,
    async cleanup() {
      await embedded.stopEmbedded();
    },
  };
}

export async function waitForCondition(
  fn: () => Promise<boolean> | boolean,
  opts: { timeoutMs?: number; intervalMs?: number; label?: string } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const intervalMs = opts.intervalMs ?? 100;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${opts.label ?? "condition"}`);
}

export async function waitForJobStage(
  fdb: FactoryDb,
  jobId: string,
  expectedStage: string | readonly string[],
  timeoutMs = 20_000,
): Promise<string> {
  const allowed = Array.isArray(expectedStage) ? expectedStage : [expectedStage];
  let lastStage = "missing";
  await waitForCondition(
    async () => {
      const row = await fdb.queryOne<{ stage: string }>("SELECT stage FROM jobs WHERE id = $1", [jobId]);
      lastStage = row?.stage ?? "missing";
      return allowed.includes(lastStage);
    },
    { timeoutMs, label: `job ${jobId} stage in [${allowed.join(",")}] (last=${lastStage})` },
  );
  return lastStage;
}
