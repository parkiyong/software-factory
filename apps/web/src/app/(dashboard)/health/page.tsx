import { HealthConsole } from "@/components/health/health-console";
import { loadHealthData } from "@/services";

export const dynamic = "force-dynamic";

export default async function HealthPage() {
  const data = await loadHealthData(Date.now());
  return <HealthConsole data={data} />;
}
