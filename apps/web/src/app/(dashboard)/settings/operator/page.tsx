import { OperatorClient } from "@/components/settings/operator-client";
import { resolveOperator } from "@/operator";

export const dynamic = "force-dynamic";

export default async function OperatorPage() {
  const { operator, proxyManaged } = await resolveOperator();
  return <OperatorClient currentHandle={operator.handle} proxyManaged={proxyManaged} />;
}
