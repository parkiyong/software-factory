import { Suspense } from "react";
import { listRepos, listSecretMeta } from "@factory/db";
import { ReposClient, type RepoItem } from "@/components/repos/repos-client";
import { getServices } from "@/services";

export const dynamic = "force-dynamic";

export default function ReposPage() {
  const s = getServices();
  const repos: RepoItem[] = listRepos(s.fdb).map((r) => ({
    fullName: r.fullName,
    enabled: r.enabled,
    autonomy: r.autonomy,
    requireReview: r.requireReview,
    defaultHarness: r.defaultHarness,
    defaultModel: r.defaultModel,
    maxInFlight: r.maxInFlight,
    onboardingStatus: r.onboardingStatus,
    secrets: listSecretMeta(s.fdb, `repo:${r.fullName}`).map((m) => ({
      name: m.name,
      allowInChecks: m.allowInChecks,
    })),
  }));
  return (
    <Suspense fallback={null}>
      <ReposClient repos={repos} />
    </Suspense>
  );
}
