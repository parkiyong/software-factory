import { openDatabase } from "../client.js";
import { runMigrations } from "../migrate.js";
import { rebuildProjections } from "../store.js";

const databaseUrl = process.env.DATABASE_URL ?? "postgresql://factory:factory@localhost:5432/factory";
const checkOnly = process.argv.includes("--check");
const fdb = openDatabase(databaseUrl);
try {
  await runMigrations(fdb);
  const readSnapshot = async () =>
    JSON.stringify({
      jobs: await fdb.query("SELECT * FROM jobs ORDER BY id"),
      attempts: await fdb.query("SELECT * FROM attempts ORDER BY id"),
      turns: await fdb.query("SELECT * FROM turns ORDER BY id"),
      commands: await fdb.query("SELECT * FROM commands ORDER BY id"),
      merges: await fdb.query("SELECT * FROM merges ORDER BY id"),
    });

  const snapshotBefore = checkOnly ? await readSnapshot() : null;
  const { replayed } = await rebuildProjections(fdb);
  if (checkOnly && snapshotBefore !== null) {
    const snapshotAfter = await readSnapshot();
    if (snapshotBefore !== snapshotAfter) {
      console.error("Projection drift detected during db:rebuild --check!");
      process.exitCode = 1;
    } else {
      console.log(`Projection check passed (${replayed} events replayed).`);
    }
  } else {
    console.log(`Rebuilt projections from ${replayed} events.`);
  }
} finally {
  await fdb.close();
}
