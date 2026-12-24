import { openDatabase } from "../client.js";
import { runMigrations } from "../migrate.js";
import { keyRingFromEnv } from "../sealed.js";
import { resealAll } from "../store.js";

const databaseUrl = process.env.DATABASE_URL ?? "postgresql://factory:factory@localhost:5432/factory";
const fdb = openDatabase(databaseUrl);
try {
  await runMigrations(fdb);
  const ring = keyRingFromEnv();
  const { updated, current } = await resealAll(fdb, ring);
  console.log(`Reseal complete: ${updated} updated, ${current} already current.`);
} finally {
  await fdb.close();
}
