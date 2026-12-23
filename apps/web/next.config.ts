import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  serverExternalPackages: ["node:sqlite", "drizzle-orm"],
  transpilePackages: [
    "@factory/core",
    "@factory/events",
    "@factory/db",
    "@factory/queue",
    "@factory/git-host",
    "@factory/sources",
    "@factory/chat",
    "@factory/identity",
  ],
};

export default nextConfig;
