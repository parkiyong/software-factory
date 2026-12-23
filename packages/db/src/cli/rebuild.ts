import { openDatabase } from "../client.js";
import { runMigrations } from "../migrate.js";
import { rebuildProjections } from "../store.js";

const dbPath = process.env.DATABASE_PATH ?? "./data/factory.db";
const checkOnly = process.argv.includes("--check");
const fdb = openDatabase(dbPath);
try {
  runMigrations(fdb);
  const snapshotBefore = checkOnly
    ? JSON.stringify({
        jobs: fdb.sqlite.prepare("SELECT * FROM jobs ORDER BY id").all(),
        attempts: fdb.sqlite.prepare("SELECT * FROM attempts ORDER BY id").all(),
        turns: fdb.sqlite.prepare("SELECT * FROM turns ORDER BY id").all(),
        commands: fdb.sqlite.prepare("SELECT * FROM commands ORDER BY id").all(),
        merges: fdb.sqlite.prepare("SELECT * FROM merges ORDER BY id").all(),
      })
    : null;
  const { replayed } = rebuildProjections(fdb);
  if (checkOnly && snapshotBefore !== null) {
    const snapshotAfter = JSON.stringify({
      jobs: fdb.sqlite.prepare("SELECT * FROM jobs ORDER BY id").all(),
      attempts: fdb.sqlite.prepare("SELECT * FROM attempts ORDER BY id").all(),
      turns: fdb.sqlite.prepare("SELECT * FROM turns ORDER BY id").all(),
      commands: fdb.sqlite.prepare("SELECT * FROM commands ORDER BY id").all(),
      merges: fdb.sqlite.prepare("SELECT * FROM merges ORDER BY id").all(),
    });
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
  fdb.close();
}
