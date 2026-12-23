import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDatabase, runMigrations } from "@factory/db";
import { describe, expect, it } from "vitest";
import { SqliteTaskQueue } from "./queue.js";
import { TaskRunner } from "./runner.js";

function tempQueue() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "factory-queue-test-"));
  const fdb = openDatabase(path.join(dir, "queue.db"));
  runMigrations(fdb);
  const queue = new SqliteTaskQueue(fdb);
  return { dir, fdb, queue };
}

describe("@factory/queue", () => {
  it("deduplicates by idempotency key and claims exclusively", async () => {
    const { dir, fdb, queue } = tempQueue();
    try {
      const a = await queue.start("advanceJob", { jobId: "j1" }, "adv:j1:1");
      const b = await queue.start("advanceJob", { jobId: "j1" }, "adv:j1:1");
      expect(a.duplicate).toBe(false);
      expect(b.duplicate).toBe(true);
      expect(b.runId).toBe(a.runId);

      const c1 = queue.claimNext("w1", ["advanceJob"]);
      const c2 = queue.claimNext("w2", ["advanceJob"]);
      expect(c1?.id).toBe(a.runId);
      expect(c2).toBeNull();
    } finally {
      fdb.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reaps expired leases and retries with backoff until exhausted", async () => {
    const { dir, fdb, queue } = tempQueue();
    try {
      const { runId } = await queue.start("runTurn", { turnId: "t1" }, "turn:t1", { maxRetries: 1 });
      const now = Date.now();
      const first = queue.claimNext("dead-worker", ["runTurn"], now, 10_000);
      expect(first?.attempt).toBe(1);

      const reaped1 = queue.reapExpiredLeases(now + 20_000);
      expect(reaped1).toEqual({ retried: 1, failed: 0 });
      expect(await queue.status(runId)).toBe("pending");

      const second = queue.claimNext("new-worker", ["runTurn"], now + 60_000, 10_000);
      expect(second?.attempt).toBe(2);

      const reaped2 = queue.reapExpiredLeases(now + 80_000);
      expect(reaped2).toEqual({ retried: 0, failed: 1 });
      expect(await queue.status(runId)).toBe("failed");
    } finally {
      fdb.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("executes handlers and supports immediate cancellation", async () => {
    const { dir, fdb, queue } = tempQueue();
    try {
      let aborted = false;
      const runner = new TaskRunner(queue, {
        pools: [{ name: "fast", taskNames: ["advanceJob"], concurrency: 2 }],
        heartbeatIntervalMs: 50,
        pollIntervalMs: 50,
        handlers: {
          advanceJob: async (ctx) => {
            await new Promise<void>((resolve, reject) => {
              const t = setTimeout(resolve, 2_000);
              ctx.signal.addEventListener("abort", () => {
                clearTimeout(t);
                aborted = true;
                reject(new Error("canceled"));
              });
            });
          },
        },
      });
      runner.start();
      const { runId } = await queue.start("advanceJob", { jobId: "j9" }, "adv:j9");
      await new Promise((r) => setTimeout(r, 80));
      const cancelRes = await queue.cancel(runId);
      expect(cancelRes).toBe("cancel_requested");
      runner.cancelLocal(runId);
      await new Promise((r) => setTimeout(r, 150));
      expect(aborted).toBe(true);
      expect(await queue.status(runId)).toBe("canceled");
      await runner.stop();
    } finally {
      fdb.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces single-flight scheduler locks", () => {
    const { dir, fdb, queue } = tempQueue();
    try {
      expect(queue.acquireSchedulerLock("reconcile", "w1", 50_000, 1000)).toBe(true);
      expect(queue.acquireSchedulerLock("reconcile", "w2", 50_000, 2000)).toBe(false);
      expect(queue.acquireSchedulerLock("reconcile", "w2", 50_000, 60_000)).toBe(true);
    } finally {
      fdb.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
