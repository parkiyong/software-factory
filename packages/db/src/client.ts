import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import pg from "pg";
import * as schema from "./schema.js";

export type FactoryDrizzleDb = ReturnType<typeof drizzlePg> | ReturnType<typeof drizzlePglite>;
export { schema };

export interface QueryExecutor {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T[]>;
  queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T | undefined>;
  exec(sql: string): Promise<void>;
}

export interface FactoryDb extends QueryExecutor {
  readonly dialect: "postgres" | "pglite";
  readonly connectionString: string;
  readonly db: FactoryDrizzleDb;
  transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
  listen(channel: string, onNotification: (payload: string) => void): Promise<() => Promise<void>>;
  databaseSizeBytes(): Promise<number>;
  close(): Promise<void>;
}

const SAFE_CHANNEL_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function assertValidChannel(channel: string): string {
  if (!SAFE_CHANNEL_RE.test(channel)) {
    throw new Error(`invalid PostgreSQL LISTEN channel: ${channel}`);
  }
  return channel;
}

export function openDatabase(connectionString = process.env.DATABASE_URL ?? "postgresql://factory:factory@localhost:5432/factory"): FactoryDb {
  const pool = new pg.Pool({
    connectionString,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  const db = drizzlePg({ client: pool });

  const makeExecutor = (runner: pg.Pool | pg.PoolClient): QueryExecutor => ({
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T[]> {
      const res = await runner.query(sql, params ? [...params] : undefined);
      return res.rows as T[];
    },
    async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T | undefined> {
      const res = await runner.query(sql, params ? [...params] : undefined);
      return res.rows[0] as T | undefined;
    },
    async exec(sql: string): Promise<void> {
      await runner.query(sql);
    },
  });

  const rootExec = makeExecutor(pool);
  const listenClosers = new Set<() => Promise<void>>();

  return {
    dialect: "postgres",
    connectionString,
    db,
    query: <T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ) => rootExec.query<T>(sql, params),
    queryOne: <T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ) => rootExec.queryOne<T>(sql, params),
    exec: (sql: string) => rootExec.exec(sql),
    async transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(makeExecutor(client));
        await client.query("COMMIT");
        return result;
      } catch (err) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // Ignore rollback error if connection dropped.
        }
        throw err;
      } finally {
        client.release();
      }
    },
    async listen(channel: string, onNotification: (payload: string) => void): Promise<() => Promise<void>> {
      const safe = assertValidChannel(channel);
      let closed = false;
      let client: pg.Client | null = null;
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

      const connectListener = async () => {
        if (closed) return;
        const c = new pg.Client({ connectionString });
        client = c;
        c.on("notification", (msg) => {
          if (msg.channel === safe) {
            onNotification(msg.payload ?? "");
          }
        });
        c.on("error", () => {
          if (closed) return;
          void c.end().catch(() => {});
          if (client === c) client = null;
          if (!reconnectTimer) {
            reconnectTimer = setTimeout(() => {
              reconnectTimer = null;
              void connectListener().catch(() => {});
            }, 1_000);
            reconnectTimer.unref?.();
          }
        });
        await c.connect();
        await c.query(`LISTEN ${safe}`);
      };

      await connectListener();

      const unsub = async () => {
        closed = true;
        listenClosers.delete(unsub);
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        if (client) {
          const active = client;
          client = null;
          try {
            await active.query(`UNLISTEN ${safe}`);
          } catch {
            // ignore
          }
          await active.end().catch(() => {});
        }
      };

      listenClosers.add(unsub);
      return unsub;
    },
    async databaseSizeBytes(): Promise<number> {
      const row = await rootExec.queryOne<{ size: string | number }>(
        "SELECT pg_database_size(current_database()) AS size",
      );
      return Number(row?.size ?? 0);
    },
    async close(): Promise<void> {
      for (const unsub of [...listenClosers]) {
        await unsub();
      }
      await pool.end();
    },
  };
}

export async function openPgliteDatabase(dataDir?: string): Promise<FactoryDb> {
  const pglite = dataDir ? new PGlite(dataDir) : new PGlite();
  await pglite.waitReady;
  const db = drizzlePglite({ client: pglite });

  // Serialize transactions on single-connection PGlite to prevent interleaved BEGIN/COMMIT.
  let txChain: Promise<void> = Promise.resolve();

  const execOn = (target: Pick<PGlite, "query" | "exec">): QueryExecutor => ({
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T[]> {
      const res = await target.query<T>(sql, params ? [...params] : undefined);
      return res.rows;
    },
    async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T | undefined> {
      const res = await target.query<T>(sql, params ? [...params] : undefined);
      return res.rows[0];
    },
    async exec(sql: string): Promise<void> {
      await target.exec(sql);
    },
  });

  const rootExec = execOn(pglite);
  const listenClosers = new Set<() => Promise<void>>();

  return {
    dialect: "pglite",
    connectionString: dataDir ? `pglite://${dataDir}` : "pglite://memory",
    db,
    query: <T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ) => rootExec.query<T>(sql, params),
    queryOne: <T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ) => rootExec.queryOne<T>(sql, params),
    exec: (sql: string) => rootExec.exec(sql),
    async transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const prev = txChain;
      txChain = prev.then(() => gate);
      await prev;
      try {
        return await pglite.transaction(async (tx) => {
          const txExec: QueryExecutor = {
            async query<R extends Record<string, unknown> = Record<string, unknown>>(
              sql: string,
              params?: readonly unknown[],
            ): Promise<R[]> {
              const res = await tx.query<R>(sql, params ? [...params] : undefined);
              return res.rows;
            },
            async queryOne<R extends Record<string, unknown> = Record<string, unknown>>(
              sql: string,
              params?: readonly unknown[],
            ): Promise<R | undefined> {
              const res = await tx.query<R>(sql, params ? [...params] : undefined);
              return res.rows[0];
            },
            async exec(sql: string): Promise<void> {
              // PGlite Transaction lacks multi-statement exec; execute statements sequentially.
              const statements = sql
                .split(/;\s*(?:\n|$)/)
                .map((s) => s.trim())
                .filter(Boolean);
              for (const stmt of statements) {
                await tx.query(stmt);
              }
            },
          };
          return fn(txExec);
        });
      } finally {
        release();
      }
    },
    async listen(channel: string, onNotification: (payload: string) => void): Promise<() => Promise<void>> {
      const safe = assertValidChannel(channel);
      const unsub = await pglite.listen(safe, (payload) => {
        onNotification(payload);
      });
      const wrapped = async () => {
        listenClosers.delete(wrapped);
        await unsub();
      };
      listenClosers.add(wrapped);
      return wrapped;
    },
    async databaseSizeBytes(): Promise<number> {
      try {
        const row = await rootExec.queryOne<{ size: string | number }>(
          "SELECT pg_database_size(current_database()) AS size",
        );
        return Number(row?.size ?? 0);
      } catch {
        return 0;
      }
    },
    async close(): Promise<void> {
      for (const unsub of [...listenClosers]) {
        await unsub().catch(() => {});
      }
      await pglite.close();
    },
  };
}
