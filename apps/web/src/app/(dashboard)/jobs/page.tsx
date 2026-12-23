import { cookies } from "next/headers";
import { Suspense } from "react";
import { JobsWorkspace } from "@/components/jobs/jobs-workspace";

export const dynamic = "force-dynamic";

export default async function JobsPage() {
  const jar = await cookies();
  const initialView = jar.get("jobs_view")?.value === "board" ? "board" : "list";
  return (
    <Suspense fallback={null}>
      <JobsWorkspace initialView={initialView} />
    </Suspense>
  );
}
