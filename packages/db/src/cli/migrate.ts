import { openDatabase } from "../client.js";
import { runMigrations } from "../migrate.js";

const databaseUrl = process.env.DATABASE_URL ?? "postgresql://factory:factory@localhost:5432/factory";
const fdb = openDatabase(databaseUrl);
try {
  const applied = await runMigrations(fdb);
  console.log(`PostgreSQL migrations complete: ${applied.length === 0 ? "up to date" : applied.join(", ")}`);
} finally {
  await fdb.close();
}
