import { z } from "zod";

export const RecipeCommand = z.string().trim().min(1).max(1000);

export const RepoRecipe = z.strictObject({
  version: z.literal(1).default(1),
  runtimes: z
    .strictObject({
      node: z.string().min(1).max(32).optional(),
      python: z.string().min(1).max(32).optional(),
      go: z.string().min(1).max(32).optional(),
      rust: z.string().min(1).max(32).optional(),
    })
    .default({}),
  install: z.array(RecipeCommand).max(20).default([]),
  checks: z.array(RecipeCommand).max(20).default([]),
  secrets: z
    .array(z.string().regex(/^[A-Z_][A-Z0-9_]{0,63}$/, "expected UPPER_SNAKE_CASE env var"))
    .max(50)
    .default([]),
  warmKey: z.array(z.string().min(1).max(256)).max(32).default([]),
});
export type RepoRecipe = z.infer<typeof RepoRecipe>;

export function parseRecipeJson(raw: string): RepoRecipe {
  const parsed: unknown = JSON.parse(raw);
  return RepoRecipe.parse(parsed);
}

/** Deterministic FNV-1a 64-bit hex digest (pure, zero node:crypto import). */
function fnv1a64Hex(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

export function computeWarmKey(
  baseImageHash: string,
  recipeRaw: string,
  lockfileHashes: Readonly<Record<string, string>>,
): string {
  const entries = Object.entries(lockfileHashes).sort(([a], [b]) => a.localeCompare(b));
  const payload = JSON.stringify({
    v: 1,
    baseImageHash,
    recipeHash: fnv1a64Hex(recipeRaw),
    lockfiles: entries,
  });
  return `wk_${fnv1a64Hex(payload)}${fnv1a64Hex(`salt:${payload}`).slice(0, 8)}`;
}
