import { notFound } from "next/navigation";
import { loadSettings } from "@factory/db";
import { JobDetail } from "@/components/jobs/job-detail";
import { Page } from "@/components/shell/page";
import { resolveOperator } from "@/operator";
import { getServices, loadJobDetail } from "@/services";

export const dynamic = "force-dynamic";

export default async function JobDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const detail = await loadJobDetail(id);
  if (!detail) notFound();

  const s = await getServices();
  const [settings, { operator }] = await Promise.all([loadSettings(s.fdb), resolveOperator()]);

  return (
    <Page crumb={detail.key} parent={{ label: "Jobs", href: "/jobs" }} width="6xl">
      <JobDetail
        initial={detail}
        computeUsdPerHour={settings.computeUsdPerHour}
        operatorHandle={operator.handle}
        titled
      />
    </Page>
  );
}
