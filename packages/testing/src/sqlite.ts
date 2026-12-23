import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDatabase, runMigrations, type FactoryDb } from "@factory/db";

export interface TempDatabase {
  dir: string;
  filePath: string;
  fdb: FactoryDb;
  cleanup(): void;
}

export function createTempDatabase(prefix = "factory-test-"): TempDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const filePath = path.join(dir, "factory.db");
  const fdb = openDatabase(filePath);
  runMigrations(fdb);
  return {
    dir,
    filePath,
    fdb,
    cleanup() {
      try {
        fdb.close();
      } catch {
        // already closed
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
