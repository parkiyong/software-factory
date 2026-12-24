import { loadSettings } from "@factory/db";
import { GeneralSettingsClient } from "@/components/settings/general-client";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const s = await getServices();
  const cfg = await loadSettings(s.fdb);
  return (
    <GeneralSettingsClient
      defaultHarness={cfg.defaultHarness}
      defaultModel={cfg.defaultModel}
      maxInFlight={cfg.maxInFlight}
      computeUsdPerHour={cfg.computeUsdPerHour}
      retentionDays={s.retentionDays}
    />
  );
}
