import { IntegrationsClient } from "@/components/settings/integrations-client";
import { loadGitHubMeta, loadTeamsMeta } from "@/services";

export const dynamic = "force-dynamic";

export default async function IntegrationsPage() {
  const [gh, teams] = await Promise.all([loadGitHubMeta(), loadTeamsMeta()]);
  return (
    <IntegrationsClient
      github={{
        configured: gh.configured,
        appId: gh.appId,
        slug: gh.slug,
        ownerLogin: gh.ownerLogin,
        installationId: gh.installationId,
      }}
      teams={teams}
    />
  );
}
