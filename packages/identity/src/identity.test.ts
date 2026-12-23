import { describe, expect, it } from "vitest";
import { OpenInternalProvider, sanitizeOperatorHandle } from "./provider.js";

describe("@factory/identity", () => {
  it("resolves proxy header when trusted, else cookie, else local-operator", async () => {
    const trusted = new OpenInternalProvider(true);
    expect(
      await trusted.resolve((n) => (n === "x-forwarded-user" ? "alice" : null), () => "bob"),
    ).toEqual({ id: "operator:alice", displayName: "alice", source: "proxy-header" });

    const untrusted = new OpenInternalProvider(false);
    expect(
      await untrusted.resolve((n) => (n === "x-forwarded-user" ? "alice" : null), () => "bob"),
    ).toEqual({ id: "operator:bob", displayName: "bob", source: "cookie" });

    expect(await untrusted.resolve(() => null)).toEqual({
      id: "operator:local-operator",
      displayName: "local-operator",
      source: "anonymous",
    });

    expect(sanitizeOperatorHandle("  Alice Smith! ")).toBe("Alice-Smith");
  });
});
