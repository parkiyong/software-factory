import { openDatabase } from "../client.js";
import { runMigrations } from "../migrate.js";

const dbPath = process.env.DATABASE_PATH ?? "./data/factory.db";
const fdb = openDatabase(dbPath);
try {
  const applied = runMigrations(fdb);
  console.log(`SQLite migrations complete (${dbPath}): ${applied.length === 0 ? "up to date" : applied.join(", ")}`);
} finally {
  fdb.close();
}
