import fs from "node:fs";
import path from "node:path";
import type { FactoryDb } from "./client.js";

function defaultMigrationsDir(): string {
  if (typeof import.meta.dirname === "string") {
    return path.resolve(import.meta.dirname, "../drizzle");
  }
  const repoCandidate = path.resolve(process.cwd(), "packages/db/drizzle");
  if (fs.existsSync(/*turbopackIgnore: true*/ repoCandidate)) return repoCandidate;
  return path.resolve(process.cwd(), "../../packages/db/drizzle");
}

export async function runMigrations(
  fdb: FactoryDb,
  migrationsDir = defaultMigrationsDir(),
): Promise<string[]> {
  if (!fs.existsSync(/*turbopackIgnore: true*/ migrationsDir)) {
    throw new Error(`migrations directory not found: ${migrationsDir}`);
  }

  const files = fs
    .readdirSync(/*turbopackIgnore: true*/ migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));

  const useAdvisoryLock = fdb.dialect === "postgres";

  return fdb.transaction(async (tx) => {
    if (useAdvisoryLock) {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('factory_migrations'))");
    }

    await tx.exec(`
      CREATE TABLE IF NOT EXISTS _factory_migrations (
        id TEXT PRIMARY KEY,
        applied_at_ms BIGINT NOT NULL
      );
    `);

    const appliedRows = await tx.query<{ id: string }>("SELECT id FROM _factory_migrations");
    const applied = new Set(appliedRows.map((row) => row.id));

    const newlyApplied: string[] = [];
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = fs.readFileSync(
        /*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ migrationsDir, file),
        "utf8",
      );
      await tx.exec(sql);
      await tx.query("INSERT INTO _factory_migrations (id, applied_at_ms) VALUES ($1, $2)", [
        file,
        Date.now(),
      ]);
      newlyApplied.push(file);
    }
    return newlyApplied;
  });
}
