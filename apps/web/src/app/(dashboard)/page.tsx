import { listConnections, listRepos, loadSettings } from "@factory/db";
import { HomeClient } from "@/components/home/home-client";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export default function HomePage() {
  const s = getServices();
  const repos = listRepos(s.fdb)
    .filter((r) => r.enabled)
    .map((r) => ({
      fullName: r.fullName,
      defaultHarness: r.defaultHarness,
      defaultModel: r.defaultModel,
    }));
  const connected = listConnections(s.fdb).map((c) => c.harness);
  const settings = loadSettings(s.fdb);

  return (
    <HomeClient
      repos={repos}
      connectedHarnesses={connected}
      defaultHarness={settings.defaultHarness}
      defaultModel={settings.defaultModel}
    />
  );
}
