import fs from "node:fs";
import path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/node-sqlite";
import * as schema from "./schema.js";

export type FactoryDrizzleDb = ReturnType<typeof drizzle>;
export { schema };

export interface FactoryDb {
  readonly path: string;
  readonly sqlite: DatabaseSync;
  readonly db: FactoryDrizzleDb;
  runImmediate<T>(fn: () => T): T;
  walCheckpoint(mode?: "PASSIVE" | "FULL" | "RESTART" | "TRUNCATE"): void;
  backupTo(destPath: string): Promise<void>;
  close(): void;
}

function isBusyError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.message.includes("SQLITE_BUSY") || err.message.includes("database is locked");
}

function sleepSync(ms: number): void {
  const buf = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(buf), 0, 0, ms);
}

export function openDatabase(dbPath: string): FactoryDb {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 10000;
    PRAGMA foreign_keys = ON;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -32000;
  `);

  const db = drizzle({ client: sqlite });

  const runImmediate = <T>(fn: () => T): T => {
    for (let attempt = 0; ; attempt++) {
      try {
        sqlite.exec("BEGIN IMMEDIATE");
        break;
      } catch (err) {
        if (isBusyError(err) && attempt < 20) {
          sleepSync(Math.min(500, 10 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
    try {
      const result = fn();
      sqlite.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        sqlite.exec("ROLLBACK");
      } catch {
        // Ignore rollback errors if connection already reset transaction.
      }
      throw err;
    }
  };

  return {
    path: dbPath,
    sqlite,
    db,
    runImmediate,
    walCheckpoint(mode = "PASSIVE") {
      sqlite.exec(`PRAGMA wal_checkpoint(${mode})`);
    },
    async backupTo(destPath: string) {
      fs.mkdirSync(path.dirname(path.resolve(destPath)), { recursive: true });
      await backup(sqlite, destPath);
    },
    close() {
      sqlite.close();
    },
  };
}
