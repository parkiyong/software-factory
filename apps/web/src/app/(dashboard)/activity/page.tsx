import { listActivity } from "@factory/db";
import { ActivityClient } from "@/components/activity/activity-client";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export default function ActivityPage() {
  const items = listActivity(getServices().fdb, 100);
  return <ActivityClient initial={items} />;
}
