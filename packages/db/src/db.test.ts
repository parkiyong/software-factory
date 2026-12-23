import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDatabase } from "./client.js";
import { runMigrations } from "./migrate.js";
import { listBoard, loadSecrets, saveSecret } from "./queries.js";
import { keyIdOf, openSealed, seal } from "./sealed.js";
import { appendEvent, appendTurnLines, rebuildProjections, resealAll, VersionConflict } from "./store.js";
import { encodeLine } from "@factory/events";

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "factory-db-test-"));
  const file = path.join(dir, "test.db");
  const fdb = openDatabase(file);
  runMigrations(fdb);
  return { dir, file, fdb };
}

describe("@factory/db", () => {
  it("appends idempotently, checks expectedVersion, and rebuilds projections deterministically", () => {
    const { dir, fdb } = tempDb();
    try {
      const r1 = appendEvent(fdb, {
        stream: "job:j1",
        idempotencyKey: "claim:j1",
        type: "job.claimed",
        actor: "operator:alice",
        payload: {
          jobId: "j1",
          jobKey: "GH-1",
          source: "github",
          externalId: "gh:1",
          sourceUrl: "https://github.com/acme/app/issues/1",
          repo: "acme/app",
          title: "Fix login",
          description: "Details",
          harness: "opencode",
          model: null,
          branch: "factory/gh-1-a1",
        },
      });
      expect(r1.duplicate).toBe(false);
      const r1Dup = appendEvent(fdb, {
        stream: "job:j1",
        idempotencyKey: "claim:j1",
        type: "job.claimed",
        actor: "operator:alice",
        payload: r1.event.payload,
      });
      expect(r1Dup.duplicate).toBe(true);
      expect(r1Dup.event.seq).toBe(r1.event.seq);

      expect(() =>
        appendEvent(fdb, {
          stream: "job:j1",
          idempotencyKey: "bad-ver",
          type: "job.stage_changed",
          expectedVersion: 99,
          payload: { from: "queued", to: "implementing", cause: "agent_report" },
        }),
      ).toThrow(VersionConflict);

      appendEvent(fdb, {
        stream: "job:j1",
        idempotencyKey: "stage:j1:1",
        type: "job.stage_changed",
        expectedVersion: 1,
        payload: { from: "queued", to: "implementing", cause: "agent_report" },
      });
      appendEvent(fdb, {
        stream: "attempt:j1#1",
        idempotencyKey: "turn:req:t1",
        type: "turn.requested",
        payload: {
          turnId: "t1",
          jobId: "j1",
          attempt: 1,
          n: 1,
          kind: "initial",
          harness: "opencode",
          model: null,
          promptNote: null,
        },
      });

      const lines = [
        encodeLine(1, "2026-12-23T12:00:00.000Z", "stage.reported", { stage: "implementing", summary: "Working" }),
        encodeLine(2, "2026-12-23T12:00:01.000Z", "agent.text", { text: "Hello", role: "assistant" }),
      ];
      const added = appendTurnLines(fdb, "t1", lines);
      expect(added).toHaveLength(2);
      // Duplicate replay yields 0 new rows.
      expect(appendTurnLines(fdb, "t1", lines)).toHaveLength(0);

      const before = listBoard(fdb);
      expect(before).toHaveLength(1);
      expect(before[0]?.stage).toBe("implementing");

      const { replayed } = rebuildProjections(fdb);
      expect(replayed).toBe(5);
      const after = listBoard(fdb);
      expect(after).toEqual(before);
    } finally {
      fdb.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("seals secrets with AAD binding and supports zero-downtime key rotation", () => {
    const { dir, fdb } = tempDb();
    try {
      const key1 = "a".repeat(64);
      const key2 = "b".repeat(64);
      const blob = seal(key1, "col:one", "super-secret");
      expect(blob.startsWith(`v1.${keyIdOf(key1)}.`)).toBe(true);
      expect(openSealed({ current: key1 }, "col:one", blob)).toBe("super-secret");
      expect(() => openSealed({ current: key1 }, "col:two", blob)).toThrow();

      saveSecret(fdb, key1, "repo:acme/app", "API_TOKEN", "tok-123", true);
      expect(loadSecrets(fdb, { current: key1 }, "repo:acme/app")).toEqual({ API_TOKEN: "tok-123" });

      const rotated = resealAll(fdb, { current: key2, previous: key1 });
      expect(rotated).toEqual({ updated: 1, current: 0 });
      expect(loadSecrets(fdb, { current: key2 }, "repo:acme/app")).toEqual({ API_TOKEN: "tok-123" });
      expect(resealAll(fdb, { current: key2 })).toEqual({ updated: 0, current: 1 });
    } finally {
      fdb.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("creates consistent online SQLite hot backups", async () => {
    const { dir, fdb } = tempDb();
    const backupFile = path.join(dir, "backup.db");
    try {
      saveSecret(fdb, "k".repeat(64), "repo:a/b", "S", "val");
      await fdb.backupTo(backupFile);
      const copy = openDatabase(backupFile);
      try {
        expect(loadSecrets(copy, { current: "k".repeat(64) }, "repo:a/b")).toEqual({ S: "val" });
      } finally {
        copy.close();
      }
    } finally {
      fdb.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
