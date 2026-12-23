import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.next/**",
      "**/out/**",
      "**/coverage/**",
      "**/*.d.ts",
      "apps/web/next-env.d.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      "no-console": "off",
    },
  },
  // Pure domain boundary: packages/core may only import zod.
  {
    files: ["packages/core/src/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["node:*"], message: "packages/core must remain pure (no node:* imports)." },
            { group: ["@factory/*"], message: "packages/core must not import other @factory packages." },
            {
              group: ["fs", "path", "http", "https", "crypto", "child_process", "os", "net", "sqlite", "drizzle-orm*"],
              message: "packages/core must remain pure with zero I/O.",
            },
          ],
        },
      ],
    },
  },
  // Pure events boundary: packages/events may only import zod and @factory/core.
  {
    files: ["packages/events/src/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["node:*"], message: "packages/events must remain pure (no node:* imports)." },
            {
              group: [
                "@factory/db",
                "@factory/db/*",
                "@factory/queue",
                "@factory/queue/*",
                "@factory/sandbox",
                "@factory/sandbox/*",
                "@factory/driver",
                "@factory/driver/*",
                "@factory/git-host",
                "@factory/git-host/*",
                "@factory/sources",
                "@factory/sources/*",
                "@factory/chat",
                "@factory/chat/*",
                "@factory/identity",
                "@factory/identity/*",
                "@factory/worker",
                "@factory/worker/*",
                "@factory/web",
                "@factory/web/*",
                "@factory/testing",
                "@factory/testing/*",
              ],
              message: "packages/events may only depend on zod and @factory/core.",
            },
          ],
        },
      ],
    },
  },
  // Sandbox-side driver boundary: never import credentials, DB, sandbox client, or external adapters.
  {
    files: ["packages/driver/src/bin/**/*.ts", "packages/driver/src/report-mcp/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@factory/db",
                "@factory/db/*",
                "@factory/queue",
                "@factory/queue/*",
                "@factory/sandbox",
                "@factory/sandbox/*",
                "@factory/git-host",
                "@factory/git-host/*",
                "@factory/sources",
                "@factory/sources/*",
                "@factory/chat",
                "@factory/chat/*",
                "@factory/identity",
                "@factory/identity/*",
                "@factory/worker",
                "@factory/worker/*",
                "@factory/web",
                "@factory/web/*",
              ],
              message: "In-sandbox driver code must not import host credentials, database, or external adapters.",
            },
          ],
        },
      ],
    },
  },
  // Web boundary: never touch Docker or import worker executors directly.
  {
    files: ["apps/web/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@factory/sandbox/docker",
                "@factory/sandbox/docker/*",
                "@factory/sandbox",
                "@factory/sandbox/*",
                "@factory/worker",
                "@factory/worker/*",
              ],
              message: "apps/web must not import Docker sandbox providers or worker executors; use internal Lens RPC and the task queue.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["**/*.mjs", "**/*.cjs", "**/*.js"],
    languageOptions: {
      globals: {
        console: "readonly",
        process: "readonly",
        Buffer: "readonly",
        URL: "readonly",
        fetch: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
      },
    },
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
);
