import { listConnections } from "@factory/db";
import { HarnessesClient } from "@/components/settings/harnesses-client";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export default async function HarnessesPage() {
  const s = await getServices();
  const connected = (await listConnections(s.fdb)).map((c) => ({
    harness: c.harness,
    method: c.method,
    status: c.status,
  }));
  return <HarnessesClient connected={connected} />;
}
