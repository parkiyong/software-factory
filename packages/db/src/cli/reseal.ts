import { openDatabase } from "../client.js";
import { runMigrations } from "../migrate.js";
import { keyRingFromEnv } from "../sealed.js";
import { resealAll } from "../store.js";

const dbPath = process.env.DATABASE_PATH ?? "./data/factory.db";
const fdb = openDatabase(dbPath);
try {
  runMigrations(fdb);
  const ring = keyRingFromEnv();
  const { updated, current } = resealAll(fdb, ring);
  console.log(`Reseal complete: ${updated} updated, ${current} already current.`);
} finally {
  fdb.close();
}
