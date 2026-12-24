import { openDatabase, openPgliteDatabase, runMigrations, type FactoryDb } from "@factory/db";

export interface TempDatabase {
  fdb: FactoryDb;
  cleanup(): Promise<void>;
}

/**
 * Creates an isolated PostgreSQL test database (in-process PGlite by default, or
 * TEST_DATABASE_URL if explicitly provided) with all migrations applied.
 */
export async function createTempDatabase(): Promise<TempDatabase> {
  const fdb = process.env.TEST_DATABASE_URL
    ? openDatabase(process.env.TEST_DATABASE_URL)
    : await openPgliteDatabase();
  await runMigrations(fdb);
  return {
    fdb,
    async cleanup() {
      try {
        await fdb.close();
      } catch {
        // already closed
      }
    },
  };
}
