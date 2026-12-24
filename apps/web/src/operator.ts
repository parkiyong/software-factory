import { cookies, headers } from "next/headers";
import { OpenInternalProvider, OPERATOR_COOKIE, type Operator } from "@factory/identity";
import { getServices } from "./services";

export { OPERATOR_COOKIE };

export async function resolveOperator(): Promise<{
  operator: Operator & { handle: string };
  proxyManaged: boolean;
}> {
  const s = await getServices();
  const provider = new OpenInternalProvider(s.trustProxyHeaders);
  const hdrs = await headers();
  const jar = await cookies();
  const op = await provider.resolve(
    (name) => hdrs.get(name),
    (name) => jar.get(name)?.value,
  );
  return {
    operator: { ...op, handle: op.displayName },
    proxyManaged: op.source === "proxy-header",
  };
}
