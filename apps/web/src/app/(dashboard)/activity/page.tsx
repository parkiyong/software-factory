import { listActivity } from "@factory/db";
import { ActivityClient } from "@/components/activity/activity-client";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export default async function ActivityPage() {
  const s = await getServices();
  const items = await listActivity(s.fdb, 100);
  return <ActivityClient initial={items} />;
}
