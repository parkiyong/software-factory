export interface Operator {
  id: string;
  displayName: string;
  source: "proxy-header" | "cookie" | "anonymous";
}

export type HeaderReader = (name: string) => string | null | undefined;

export interface IdentityProvider {
  readonly kind: string;
  resolve(getHeader: HeaderReader, getCookie?: (name: string) => string | undefined): Promise<Operator>;
}

export const OPERATOR_COOKIE = "factory_operator";

export function sanitizeOperatorHandle(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_.:@-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return cleaned || null;
}

export class OpenInternalProvider implements IdentityProvider {
  public readonly kind = "open-internal";

  constructor(private readonly trustProxyHeaders = process.env.FACTORY_TRUST_PROXY_HEADERS === "true") {}

  async resolve(
    getHeader: HeaderReader,
    getCookie?: (name: string) => string | undefined,
  ): Promise<Operator> {
    if (this.trustProxyHeaders) {
      const header = sanitizeOperatorHandle(
        getHeader("x-forwarded-user") ?? getHeader("remote-user"),
      );
      if (header) {
        return { id: `operator:${header}`, displayName: header, source: "proxy-header" };
      }
    }
    const cookieVal = sanitizeOperatorHandle(getCookie?.(OPERATOR_COOKIE));
    if (cookieVal) {
      return { id: `operator:${cookieVal}`, displayName: cookieVal, source: "cookie" };
    }
    return { id: "operator:local-operator", displayName: "local-operator", source: "anonymous" };
  }
}
