import { describe, expect, it } from "vitest";
import { encodeLine } from "@factory/events";
import { openPgliteDatabase } from "./client.js";
import { runMigrations } from "./migrate.js";
import { listBoard, loadSecrets, loadSettings, saveSecret } from "./queries.js";
import { keyIdOf, openSealed, seal } from "./sealed.js";
import {
  appendEvent,
  appendTurnLines,
  EVENTS_NOTIFY_CHANNEL,
  rebuildProjections,
  resealAll,
  VersionConflict,
} from "./store.js";

async function tempDb() {
  const fdb = await openPgliteDatabase();
  await runMigrations(fdb);
  return fdb;
}

describe("@factory/db (PostgreSQL)", () => {
  it("appends idempotently, checks expectedVersion, and rebuilds projections deterministically", async () => {
    const fdb = await tempDb();
    try {
      const r1 = await appendEvent(fdb, {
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
      const r1Dup = await appendEvent(fdb, {
        stream: "job:j1",
        idempotencyKey: "claim:j1",
        type: "job.claimed",
        actor: "operator:alice",
        payload: r1.event.payload,
      });
      expect(r1Dup.duplicate).toBe(true);
      expect(r1Dup.event.seq).toBe(r1.event.seq);

      await expect(
        appendEvent(fdb, {
          stream: "job:j1",
          idempotencyKey: "bad-ver",
          type: "job.stage_changed",
          expectedVersion: 99,
          payload: { from: "queued", to: "implementing", cause: "agent_report" },
        }),
      ).rejects.toThrow(VersionConflict);

      await appendEvent(fdb, {
        stream: "job:j1",
        idempotencyKey: "stage:j1:1",
        type: "job.stage_changed",
        expectedVersion: 1,
        payload: { from: "queued", to: "implementing", cause: "agent_report" },
      });
      await appendEvent(fdb, {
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
      const added = await appendTurnLines(fdb, "t1", lines);
      expect(added).toHaveLength(2);
      expect(await appendTurnLines(fdb, "t1", lines)).toHaveLength(0);

      const before = await listBoard(fdb);
      expect(before).toHaveLength(1);
      expect(before[0]?.stage).toBe("implementing");

      const { replayed } = await rebuildProjections(fdb);
      expect(replayed).toBe(5);
      const after = await listBoard(fdb);
      expect(after).toEqual(before);
    } finally {
      await fdb.close();
    }
  });

  it("seals secrets with AAD binding and supports zero-downtime key rotation", async () => {
    const fdb = await tempDb();
    try {
      const key1 = "a".repeat(64);
      const key2 = "b".repeat(64);
      const blob = seal(key1, "col:one", "super-secret");
      expect(blob.startsWith(`v1.${keyIdOf(key1)}.`)).toBe(true);
      expect(openSealed({ current: key1 }, "col:one", blob)).toBe("super-secret");
      expect(() => openSealed({ current: key1 }, "col:two", blob)).toThrow();

      await saveSecret(fdb, key1, "repo:acme/app", "API_TOKEN", "tok-123", true);
      expect(await loadSecrets(fdb, { current: key1 }, "repo:acme/app")).toEqual({ API_TOKEN: "tok-123" });

      const rotated = await resealAll(fdb, { current: key2, previous: key1 });
      expect(rotated).toEqual({ updated: 1, current: 0 });
      expect(await loadSecrets(fdb, { current: key2 }, "repo:acme/app")).toEqual({ API_TOKEN: "tok-123" });
      expect(await resealAll(fdb, { current: key2 })).toEqual({ updated: 0, current: 1 });
    } finally {
      await fdb.close();
    }
  });

  it("emits native PostgreSQL LISTEN/NOTIFY notifications on event commits", async () => {
    const fdb = await tempDb();
    try {
      const received: string[] = [];
      const unsub = await fdb.listen(EVENTS_NOTIFY_CHANNEL, (payload) => {
        received.push(payload);
      });
      try {
        const res = await appendEvent(fdb, {
          stream: "repo:acme/app",
          idempotencyKey: "repo:add:acme/app",
          type: "repo.added",
          actor: "operator:alice",
          payload: { repo: "acme/app" },
        });
        await new Promise((r) => setTimeout(r, 50));
        expect(received).toContain(String(res.event.seq));
      } finally {
        await unsub();
      }
    } finally {
      await fdb.close();
    }
  });

  it("reseals github_app with github_app:default AAD, preserves zero compute rate, and retains pending commands_unpushed on turn.finished", async () => {
    const fdb = await tempDb();
    try {
      const key1 = "c".repeat(64);
      const key2 = "d".repeat(64);
      // Case 1: legacy AAD (github_app.sealed_secrets) under the *current* key must still migrate to github_app:default.
      const legacySameKey = seal(key2, "github_app.sealed_secrets", JSON.stringify({ privateKeyPem: "pem-legacy" }));
      await fdb.query(
        `INSERT INTO github_app (id, app_id, slug, html_url, owner_login, client_id, sealed_secrets, created_at_ms)
         VALUES ('default', 123, 'factory-app', 'https://github.com/apps/factory-app', 'acme', 'cid', $1, $2)`,
        [legacySameKey, Date.now()],
      );
      expect(await resealAll(fdb, { current: key2 })).toEqual({ updated: 1, current: 0 });
      const migratedRow = await fdb.queryOne<{ sealed_secrets: string }>(
        "SELECT sealed_secrets FROM github_app WHERE id = 'default'",
      );
      expect(JSON.parse(openSealed({ current: key2 }, "github_app:default", migratedRow!.sealed_secrets))).toEqual({
        privateKeyPem: "pem-legacy",
      });

      // Case 2: key rotation from key1 -> key2 with github_app:default AAD.
      const sealedGh = seal(key1, "github_app:default", JSON.stringify({ privateKeyPem: "pem-1" }));
      await fdb.query("UPDATE github_app SET sealed_secrets = $1 WHERE id = 'default'", [sealedGh]);
      const rotated = await resealAll(fdb, { current: key2, previous: key1 });
      expect(rotated).toEqual({ updated: 1, current: 0 });
      const ghRow = await fdb.queryOne<{ sealed_secrets: string }>(
        "SELECT sealed_secrets FROM github_app WHERE id = 'default'",
      );
      expect(JSON.parse(openSealed({ current: key2 }, "github_app:default", ghRow!.sealed_secrets))).toEqual({
        privateKeyPem: "pem-1",
      });

      await fdb.query(
        `INSERT INTO workspace_settings (id, default_harness, max_in_flight, compute_usd_per_hour, updated_at_ms)
         VALUES ('default', 'claude', 4, '0', $1)`,
        [Date.now()],
      );
      expect((await loadSettings(fdb)).computeUsdPerHour).toBe(0);

      await appendEvent(fdb, {
        stream: "job:j_cmd",
        idempotencyKey: "claim:j_cmd",
        type: "job.claimed",
        actor: "operator:alice",
        payload: {
          jobId: "j_cmd",
          jobKey: "CMD-1",
          source: "dashboard",
          externalId: "ext-cmd-1",
          sourceUrl: null,
          repo: "acme/app",
          title: "Cmd test",
          description: "Test pending command",
          harness: "claude",
          model: null,
          branch: "factory/cmd-1-a1",
        },
      });
      await appendEvent(fdb, {
        stream: "attempt:j_cmd#1",
        idempotencyKey: "turn:req:t_cmd",
        type: "turn.requested",
        payload: {
          turnId: "t_cmd",
          jobId: "j_cmd",
          attempt: 1,
          n: 1,
          kind: "initial",
          harness: "claude",
          model: null,
          promptNote: null,
        },
      });
      await appendEvent(fdb, {
        stream: "command:j_cmd#1:cmd_pending",
        idempotencyKey: "cmd:req:pending",
        type: "command.requested",
        actor: "operator:alice",
        payload: {
          jobId: "j_cmd",
          attempt: 1,
          commandId: "cmd_pending",
          command: "npm test",
        },
      });
      await appendEvent(fdb, {
        stream: "attempt:j_cmd#1",
        idempotencyKey: "turn:fin:t_cmd",
        type: "turn.finished",
        payload: {
          turnId: "t_cmd",
          jobId: "j_cmd",
          attempt: 1,
          outcome: "completed",
          sessionId: "s1",
          assessment: null,
          error: null,
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: null,
        },
      });
      const jobRow = await fdb.queryOne<{ commands_unpushed: number | string }>(
        "SELECT commands_unpushed FROM jobs WHERE id = 'j_cmd'",
      );
      expect(Number(jobRow?.commands_unpushed)).toBe(1);
    } finally {
      await fdb.close();
    }
  });
});
