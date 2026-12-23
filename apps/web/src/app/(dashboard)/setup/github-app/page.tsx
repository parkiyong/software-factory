import { redirect } from "next/navigation";

export default function GitHubAppSetupPage() {
  redirect("/settings/integrations");
}
