import fs from "node:fs";
import path from "node:path";
import type { FactoryDb } from "./client.js";

const DEFAULT_MIGRATIONS_DIR = path.resolve(import.meta.dirname, "../drizzle");

export function runMigrations(fdb: FactoryDb, migrationsDir = DEFAULT_MIGRATIONS_DIR): string[] {
  fdb.sqlite.exec(`
    CREATE TABLE IF NOT EXISTS _factory_migrations (
      id TEXT PRIMARY KEY,
      applied_at_ms INTEGER NOT NULL
    );
  `);

  const applied = new Set(
    (
      fdb.sqlite.prepare("SELECT id FROM _factory_migrations").all() as Array<{ id: string }>
    ).map((row) => row.id),
  );

  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`migrations directory not found: ${migrationsDir}`);
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));

  const newlyApplied: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    fdb.runImmediate(() => {
      fdb.sqlite.exec(sql);
      fdb.sqlite
        .prepare("INSERT INTO _factory_migrations (id, applied_at_ms) VALUES (?, ?)")
        .run(file, Date.now());
    });
    newlyApplied.push(file);
  }
  return newlyApplied;
}
