import { listConnections, listRepos, loadSettings } from "@factory/db";
import { HomeClient } from "@/components/home/home-client";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const s = await getServices();
  const [allRepos, connections, settings] = await Promise.all([
    listRepos(s.fdb),
    listConnections(s.fdb),
    loadSettings(s.fdb),
  ]);
  const repos = allRepos
    .filter((r) => r.enabled)
    .map((r) => ({
      fullName: r.fullName,
      defaultHarness: r.defaultHarness,
      defaultModel: r.defaultModel,
    }));
  const connected = connections.map((c) => c.harness);

  return (
    <HomeClient
      repos={repos}
      connectedHarnesses={connected}
      defaultHarness={settings.defaultHarness}
      defaultModel={settings.defaultModel}
    />
  );
}
