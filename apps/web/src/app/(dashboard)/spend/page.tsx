import { resolveSpendPeriod } from "@factory/core";
import { SpendClient } from "@/components/spend/spend-client";
import { loadSpendData } from "@/services";

export const dynamic = "force-dynamic";

export default async function SpendPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; from?: string; to?: string }>;
}) {
  const sp = await searchParams;
  const period = resolveSpendPeriod(sp, Date.now());
  const data = await loadSpendData(period);
  return <SpendClient data={data} />;
}
