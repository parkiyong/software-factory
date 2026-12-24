import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  serverExternalPackages: ["pg", "drizzle-orm", "@hatchet-dev/typescript-sdk", "@grpc/grpc-js"],
  transpilePackages: [
    "@factory/core",
    "@factory/events",
    "@factory/db",
    "@factory/workflows",
    "@factory/git-host",
    "@factory/sources",
    "@factory/chat",
    "@factory/identity",
  ],
};

export default nextConfig;
