import { HealthConsole } from "@/components/health/health-console";
import { loadHealthData } from "@/services";

export const dynamic = "force-dynamic";

export default function HealthPage() {
  const data = loadHealthData(Date.now());
  return <HealthConsole data={data} />;
}
