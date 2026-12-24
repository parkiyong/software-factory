import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startEmbeddedSidecar } from "@hatchet-dev/typescript-sdk/v1/embedded";

export default async function setup(): Promise<() => Promise<void>> {
  // Always boot an isolated embedded Hatchet engine for tests; never reuse ambient prod tokens.
  const prevToken = process.env.HATCHET_CLIENT_TOKEN;
  delete process.env.HATCHET_CLIENT_TOKEN;

  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "factory-hatchet-pg-"));
  const sidecar = await startEmbeddedSidecar({
    postgresDataDir: dataDir,
    startApi: true,
    runMigrations: true,
    logLevel: "error",
  });

  process.env.TEST_HATCHET_TOKEN = sidecar.token;
  process.env.TEST_HATCHET_TENANT_ID = sidecar.tenantId;
  process.env.TEST_HATCHET_GRPC_ADDRESS = sidecar.grpcAddress;
  process.env.TEST_HATCHET_API_URL = sidecar.apiUrl;

  if (prevToken !== undefined) {
    process.env.HATCHET_CLIENT_TOKEN = prevToken;
  }

  return async () => {
    await sidecar.stop().catch(() => {});
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  };
}
