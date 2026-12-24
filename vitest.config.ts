import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig } from "vitest/config";

const root = import.meta.dirname;

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(root, "apps/web/src"),
      "@factory/core": path.resolve(root, "packages/core/src/index.ts"),
      "@factory/events": path.resolve(root, "packages/events/src/index.ts"),
      "@factory/db": path.resolve(root, "packages/db/src/index.ts"),
      "@factory/workflows": path.resolve(root, "packages/workflows/src/index.ts"),
      "@factory/sandbox": path.resolve(root, "packages/sandbox/src/index.ts"),
      "@factory/driver/host": path.resolve(root, "packages/driver/src/host.ts"),
      "@factory/driver": path.resolve(root, "packages/driver/src/index.ts"),
      "@factory/git-host": path.resolve(root, "packages/git-host/src/index.ts"),
      "@factory/sources": path.resolve(root, "packages/sources/src/index.ts"),
      "@factory/chat": path.resolve(root, "packages/chat/src/index.ts"),
      "@factory/identity": path.resolve(root, "packages/identity/src/index.ts"),
      "@factory/testing": path.resolve(root, "packages/testing/src/index.ts"),
      "@factory/worker": path.resolve(root, "apps/worker/src/index.ts"),
    },
  },
  test: {
    globalSetup: ["./packages/testing/src/hatchet-global-setup.ts"],
    include: [
      "packages/**/*.test.ts",
      "apps/worker/**/*.test.ts",
      "apps/web/**/*.test.{ts,tsx}",
      "tests/**/*.test.ts",
    ],
    exclude: ["**/node_modules/**", "**/.next/**", "**/dist/**"],
    environment: "node",
    hookTimeout: 120_000,
    testTimeout: 90_000,
  },
});
