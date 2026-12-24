# Software Factory — System Architecture

Status: Active Architecture · Last updated: 2026-12-24

Companion documents:
- [prd.md](../prd.md): product requirements, user flows, scope, risks, and acceptance criteria.
- [web-design.md](web-design.md): complete dashboard UI/UX architecture, design tokens, keyboard shortcuts, and component specifications.
- [ADR 0001: PostgreSQL & Integral Hatchet Durable Workflows](adr/0001-postgresql-and-hatchet-durable-workflows.md): rationale and trade-offs for PostgreSQL + Hatchet durable execution.

---

## 1. Design Principles & Deployment Model

Software Factory is a self-hosted autonomous coding-agent platform built to run inside a team's **internal network** using **Docker Compose**, **Node.js 22+**, **PostgreSQL 15+**, and an integral on-premise **Hatchet** durable workflow engine (`hatchet-lite`).

Core architectural principles:

1. **Single writer to the outside world.** Only `worker` services perform external mutations (GitHub pushes, PR creation, merges, reverts, issue comments, Microsoft Teams notifications) as idempotent Hatchet workflow effects. The `web` service records user intents, ingests optional webhooks, serves SSE streams, and triggers/signals Hatchet workflows.
2. **Event-sourced durability in PostgreSQL.** Every state transition is an append-only event on a versioned stream with optimistic concurrency (`expectedVersion`) serialized per stream via `pg_advisory_xact_lock`. Query tables (`jobs`, `attempts`, `turns`, `merges`) are deterministic projections updated in the same PostgreSQL transaction and rebuildable from the log (`npm run db:rebuild`).
3. **Durable job lifecycle workflows on Hatchet.** Each active job is driven by a single long-lived, eviction-enabled Hatchet durable workflow (`jobLifecycle`) that evaluates the pure `nextJobStep()` state machine, executes checkpointed child tasks (`evaluateJobStep`, `executeJobStep`, `runTurn`, `openPr`, `runChecks`), sleeps durably on `Or(SleepCondition, UserEventCondition("factory:job:signal", scope=jobId))`, and hands off via bounded continuation (`MAX_ITERATIONS_PER_RUN = 150`).
4. **Pure domain core.** `packages/core` and `packages/events` contain zero I/O, zero network calls, and zero runtime side effects (enforced by Oxlint boundary rules in `.oxlintrc.json`). All state transitions, scheduling decisions, and merge checks are pure functions.
5. **Crash-proof detached turns.** Inside every sandbox, a lightweight Node.js driver owns the ACP agent's stdio and writes sequentially numbered JSONL events to disk. The worker follows that log and persists line `seq` at stream version `seq`. **To recover from any crash, the worker reads the stream head from PostgreSQL, never the sandbox.**
6. **Pluggable boundaries.** Sandboxes, issue trackers, chat platforms, git hosts, and operator identity sit behind typed adapter interfaces so new backends can be added without modifying the orchestration core.
7. **Unified four-container footprint.** A single PostgreSQL 15.6 instance hosts both the `factory` database and Hatchet's `hatchet` database (`btree_gist`). Polling is first-class so the stack operates behind corporate firewalls with zero open inbound ports.
8. **Zero-login friction by default.** Because the dashboard lives inside a trusted internal network, no mandatory login wall is enforced. Operator attribution comes from an optional browser-stored display handle or a trusted reverse-proxy header.

---

## 2. High-Level Component Architecture

```mermaid
flowchart LR
    subgraph External["External Cloud Services (Outbound HTTPS)"]
        GH["GitHub.com\n(GitHub App API + Issues + Git)"]
        TEAMS["Microsoft Teams\n(Workflows Webhook / Bot API)"]
        LLM["LLM Providers\n(Anthropic / Google / OpenCode / Cursor)"]
    end

    subgraph InternalHost["Internal Linux Host (4-Container Docker Compose)"]
        WEB["apps/web\nNext.js 16 (Node.js 22)\nDashboard, SSE (LISTEN/NOTIFY),\n/api/llm, Optional Webhooks"]
        PG[("PostgreSQL 15.6\nDB 1: factory (Event Store + Projections)\nDB 2: hatchet (Engine State)")]
        HATCHET["hatchet-lite v0.123.4\nDurable Workflow Engine\n(gRPC :7077, UI/REST :8888)"]
        WORKER["apps/worker\nNode.js 22\nHatchet Workers (3 Pools)\nInternal Lens RPC (:4000)"]

        subgraph Sandboxes["Local Docker Sandboxes (via SandboxProvider)"]
            SB1["Job Container\n(from factory-warm image)\ndriver.mjs ⇄ ACP Agent + report-mcp"]
            SB2["Ephemeral Container\n(checks / snapshot build / login)"]
        end
    end

    Engineer["Engineer Browser\n(Internal Network)"] -->|HTTP / SSE| WEB
    Engineer -.->|Deep-links: Workflow Trace / Engine UI| HATCHET
    WEB <-->|pg Pool + LISTEN factory_events| PG
    WORKER <-->|pg Pool + NOTIFY factory_events| PG
    HATCHET <-->|PostgreSQL| PG
    WEB -->|gRPC / REST: start, signal, trigger, metrics| HATCHET
    WORKER <-->|gRPC: Durable Workers & Child Tasks| HATCHET
    WEB -->|Internal HTTP on factory-net\nLens RPC only| WORKER
    WORKER -->|Docker Engine API\n(Unix Socket)| SB1 & SB2
    WORKER <-->|Poll + Effects| GH
    WORKER -->|Adaptive Cards| TEAMS
    SB1 -->|API / Proxy Token| LLM
    SB1 -.->|Per-turn /api/llm| WEB
```

### Services (`deploy/docker-compose.yml`)

| Service | Runtime | Network & Privileges | Responsibilities |
|---|---|---|---|
| **`postgres`** | `postgres:15.6` | Internal app network (`factory-net`), persistent `postgres_data` volume. | Hosts the `factory` database (append-only events, projections, encrypted secrets, snapshots, heartbeats, `LISTEN`/`NOTIFY`) and the `hatchet` database (`btree_gist`). |
| **`hatchet-lite`** | `ghcr.io/hatchet-dev/hatchet/hatchet-lite:v0.123.4` | Internal app network (`factory-net`), host port `8888` (UI/REST), internal gRPC `7077`. | Durable workflow engine, event-triggered wakeups (`factory:job:signal`), native cron scheduling, idempotency, concurrency groups, retries/backoff, cancellation propagation, and workflow trace UI. |
| **`web`** | Node.js 22 + Next.js 16 (standalone) | Internal app network (`factory-net`), host port `3000`. **Never mounts Docker socket.** | Dashboard UI ([web-design.md](web-design.md)), Server Actions, `LISTEN`/`NOTIFY`-backed SSE live streams, `/api/llm` model proxy, verified PNG screenshot route, `/health` rollup + Hatchet UI deep-links, optional inbound webhook receivers (`/api/webhooks/github`, `/api/integrations/teams/messages`). |
| **`worker`** | Node.js 22 | Internal app network, mounts Docker Engine socket (`/var/run/docker.sock` or optional `docker-socket-proxy`). Horizontally scalable. | Hatchet worker runtime (`@factory/workflows`) across 3 pools (`factory-workflows`, `factory-turns`, `factory-builds`), durable `jobLifecycle` execution, detached turn runner, PR publisher, recipe checks, base/warm image builds, source polling, Teams notifications, and internal HTTP server (`:4000`, reachable only on `factory-net`) serving read-only **Lens RPC** and `/internal/health`. |

---

## 3. Monorepo & Tech Stack

### Tech Stack

| Layer | Technology | Rationale |
|---|---|---|
| Runtime & Package Manager | **Node.js 22+** + **npm workspaces** (`package-lock.json`) | Native workspaces, native `fetch`/`node:crypto`, zero external package-manager bootstrap, exact dependency pins (`tests/repo-checks.test.ts`). |
| Language & Validation | **TypeScript 7.1** (native `tsgo` compiler, strict) + **Zod 4** | Fast native composite builds (`tsc -b`); Zod validates every boundary (env, events, ACP payloads, recipes, webhooks, API responses). |
| Linting & Boundaries | **Oxlint** (`oxlint` + `oxlint-tsgolint` `--type-aware`) | Type-aware linting (`no-floating-promises`, `await-thenable`) and strict architectural import boundaries (`core`/`events` stay pure; `driver` never imports credentials; `web` never imports Docker or worker). |
| Testing | **Vitest** + `@testing-library/react` + **PGlite** + **Embedded Hatchet Sidecar** | Fast zero-Docker PostgreSQL (`@electric-sql/pglite`) + real embedded Hatchet engine booted once per `npm test` run with per-test namespaces. |
| Web Frontend | **Next.js 16** (App Router) + **React 19** + **Tailwind CSS 4** + **Base UI** (`@base-ui/react`) + `motion` + `lucide-react` + `next-themes` | Server Components + Server Actions, native `ReadableStream` SSE handlers, responsive UI with dark/light mode; see [web-design.md](web-design.md). |
| Database | **PostgreSQL 15+** (`pg`) + **Drizzle ORM** (`drizzle-orm/node-postgres`, `drizzle-orm/pglite`) | ACID event store & projections, `pg_advisory_xact_lock`, native `LISTEN`/`NOTIFY` for SSE, multi-worker concurrency, `pg_dump -Fc` online backups. |
| Workflow Engine | **Hatchet** (`@hatchet-dev/typescript-sdk` + `hatchet-lite`) | Integral durable workflow engine (`jobLifecycle`), eviction-enabled durable sleeps/event waits, CEL concurrency & idempotency, native crons, cancellation propagation, and execution trace UI. |
| Driver Bundler | **esbuild** | Compiles `driver.mjs` and `report-mcp.mjs` into two self-contained Node.js ESM bundles uploaded into sandboxes. |

### Monorepo Layout

```text
apps/
  web/                # Next.js 16 dashboard, LISTEN/NOTIFY SSE streams, /api/llm, optional webhooks
  worker/             # Hatchet worker runtime (3 pools), durable jobLifecycle handlers, internal Lens RPC
packages/
  core/               # Pure domain: stages, job/turn step reducers, merge policy, recipes, health
  events/             # Event registry, stream kinds, payload limits, JSONL line codec
  db/                 # Drizzle PostgreSQL schema, migrations, event store, projections, AES-GCM sealing, LISTEN/NOTIFY
  workflows/          # Integral Hatchet workflow definitions (jobLifecycle + tasks), client wrapper, worker runtime
  sandbox/            # Pluggable SandboxProvider interface + DockerSandboxProvider + base.sh
  driver/             # In-sandbox driver.mjs + report-mcp.mjs + ACP harness profiles + DriverHost
  git-host/           # Pluggable GitHostAdapter + GitHubAppAdapter (GitHub.com REST API)
  sources/            # Pluggable IssueSourceAdapter (Dashboard, GitHub Issues; extensible registry)
  chat/               # Pluggable ChatAdapter (Microsoft Teams Adaptive Cards + optional Bot)
  identity/           # Pluggable IdentityProvider (OpenInternalProvider + ProxyHeaderProvider)
  testing/            # In-memory & local fakes (GitHub, Teams, Sandbox, ACP) + PGlite & Embedded Hatchet harnesses
deploy/
  docker-compose.yml  # 4-service stack (postgres, hatchet-lite, web, worker)
  postgres/           # init-databases.sql (creates `hatchet` DB + `btree_gist`)
  Dockerfile.web      # Multi-stage Node.js 22 + Next.js standalone build
  Dockerfile.worker   # Multi-stage Node.js 22 + esbuild driver bundles
scripts/
  init.sh             # Interactive .env & cryptographic secret generator
  init-hatchet-token.sh # Provisions HATCHET_CLIENT_TOKEN against hatchet-lite
  backup-db.sh        # Online pg_dump -Fc backup helper for `factory` and `hatchet` DBs
docs/
  architecture.md     # This document
  web-design.md       # Dashboard UI/UX architecture & design system specification
  adr/                # Architecture Decision Records
prd.md                # Product Requirements Document
```

---

## 4. Pluggable Provider Contracts

Every external integration is modeled as a strict TypeScript interface registered in a central registry. Adding a new backend requires implementing one adapter and registering it — zero changes to `packages/core` or the `jobLifecycle` workflow.

### 4.1 `SandboxProvider` (`packages/sandbox`)

Abstracts sandbox lifecycle, execution, file transfer, and snapshots.

```ts
export type SandboxStatus =
  | "creating"
  | "running"
  | "suspended"
  | "errored"
  | "terminated";

export interface SandboxCreateSpec {
  id: SandboxId; // pre-allocated and recorded in PostgreSQL before create()
  name: string;
  role: "job" | "checks" | "builder" | "login";
  source: { kind: "base-image"; image: string } | { kind: "snapshot"; snapshotId: SnapshotId };
  env?: Record<string, string>;
  resources?: { cpuCores?: number; memoryMb?: number; pidsLimit?: number };
}
```

#### First Implementation: `DockerSandboxProvider`
Talks directly to the Docker Engine REST API over `/var/run/docker.sock` (or `DOCKER_HOST`) using Node.js `http.request` over Unix domain socket:
- **Labeling:** Every container and committed image carries `factory.managed=true`, `factory.sandbox_id=<id>`, and `factory.role=<role>`.
- **Container Hardening:** `CapDrop: ["ALL"]`, `SecurityOpt: ["no-new-privileges:true"]`, configurable CPU/memory/PIDs limits, optional gVisor/Kata runtime (`SANDBOX_DOCKER_RUNTIME`).
- **Warm Snapshots (OCI Images):** `factory-base:<sha12>` and `factory-warm:<repoHash>-<warmKey12>` for ~1–2 second job startup.
- **Idle Suspend / Resume:** `suspend()` issues `docker stop -t 5`; `resume()` issues `docker start`.
- **Disk Guard & Image GC:** `sweepSandboxes` cron cleans orphan containers and retired warm images; snapshot builds refuse when host free space drops below `FACTORY_MIN_DISK_FREE_PCT`.

### 4.2 `IssueSourceAdapter` (`packages/sources`)

Unifies ticket intake, status write-back, comment reply ingestion, and stop detection across all issue sources (`dashboard`, `github`, and future adapters). `pollSources` runs as a Hatchet cron (`*/2 * * * *`) and triggers `jobLifecycle` on claim or pushes `factory:job:signal` on replies/stops.

### 4.3 `ChatAdapter` (`packages/chat`)

First implementation: Microsoft Teams (`teams`), supporting both outbound Workflows webhooks (zero inbound ports) and optional interactive Bot Framework endpoints (`/api/integrations/teams/messages`).

### 4.4 `GitHostAdapter` (`packages/git-host`)

First implementation: GitHub.com App over plain `fetch` + `node:crypto`, minting narrowly scoped per-operation installation tokens.

### 4.5 `IdentityProvider` (`packages/identity`)

Default `OpenInternalProvider` never blocks requests: reads `X-Forwarded-User` / `Remote-User` when `FACTORY_TRUST_PROXY_HEADERS=true`, otherwise reads the `factory_operator` display-name cookie, otherwise falls back to `local-operator`.

### 4.6 Coding Agent Harnesses (`packages/driver/src/bin/harness.ts`)

All four harnesses (`claude`, `opencode`, `antigravity`, `cursor`) communicate with `driver.mjs` over **Agent Client Protocol (ACP)** JSON-RPC on stdin/stdout using `@agentclientprotocol/sdk`.

---

## 5. Data Model & Event Store (`packages/db`)

All Software Factory state lives in the `factory` PostgreSQL database, accessed via `pg.Pool` and Drizzle ORM (`drizzle-orm/node-postgres`), with `@electric-sql/pglite` (`drizzle-orm/pglite`) providing fast zero-Docker PostgreSQL compatibility in tests.

### 5.1 Append-Only Event Store

Table `events`:
- `seq` (`BIGSERIAL PRIMARY KEY`): global monotonic cursor for SSE live feeds.
- `stream` (`TEXT NOT NULL`): `job:<id>`, `attempt:<job>#<n>`, `turn:<id>`, `command:<job>#<n>:<id>`, `delivery:<src>:<id>`, `repo:<owner/name>`, `settings`, `source`, `chat`.
- `version` (`INTEGER NOT NULL`): strictly increasing per stream (`UNIQUE (stream, version)`).
- `idempotency_key` (`TEXT UNIQUE`): guarantees every event is applied at most once.
- `type` (`TEXT NOT NULL`): strongly typed against `packages/events` registry.
- `payload_json` (`TEXT NOT NULL`): Zod-validated JSON payload.
- `actor` (`TEXT`): `operator:<name>`, `factory`, or `source:<kind>:<externalUser>`.
- `created_at_ms` (`BIGINT NOT NULL`): UTC epoch milliseconds.

Every `appendEvent` and micro-batched `appendTurnLines` executes inside a PostgreSQL transaction that:
1. Acquires a per-stream transaction lock (`SELECT pg_advisory_xact_lock(hashtext($1))`).
2. Checks `idempotency_key` (returns existing event on duplicate).
3. Verifies `expectedVersion` when provided (throws `VersionConflict` on race).
4. Inserts the `events` row(s) and updates affected projection tables in the **same atomic transaction**.
5. Emits `SELECT pg_notify('factory_events', $1)` with the latest committed `seq` so subscribed `web` processes push SSE updates immediately.

### 5.2 Projections & Primary Tables

| Table | Kind | Purpose |
|---|---|---|
| `jobs` | Projection | Stage, stage cause, repo, source ref, harness/model, active attempt, driver lock, dismissed inbox item, `workflow_run_id` (Hatchet trace link), archive timestamp. |
| `attempts` | Projection | Attempt number, branch, pre-allocated `sandbox_id`, sandbox status, PR number/URL, head SHA, recipe check summary, awake time windows JSON. |
| `turns` | Projection | Turn kind, ACP session ID, status, outcome, Hatchet `run_id`, generation, token counts, cost USD. |
| `merges` | Projection | Merge SHA, actor (`factory` or `human`), `main_before` SHA, post-merge watch state, revert PR number. |
| `commands` | Projection | Operator-issued sandbox commands and bounded outputs. |
| `secrets` | Primary (Encrypted) | AES-256-GCM sealed values for GitHub App, LLM harnesses, repo setup secrets, Teams credentials. |
| `recipes` / `repo_recipes` | Primary | Cached `.factory/setup.json` contents and warm-key hashes per repo. |
| `base_snapshots` / `warm_snapshots` | Primary | OCI image tags, build lease owner/heartbeat, build status, duration, error details (newest 90 displayed on `/health`). |
| `heartbeats` | Primary | Latest health readings (`reconcile`, `sweep`) rendered on `/health`. |
| `pruned_jobs` / `pruned_turns` | Primary | Compact tombstone & spend records preserved after 90-day event retention pruning. |

**Deterministic Rebuild:** Running `npm run db:rebuild` deletes all projection rows and replays `events` in `seq` order inside a single transaction, proving projections never drift from the log.

---

## 6. Integral Hatchet Durable Workflows (`packages/workflows`)

Operational workflow orchestration runs on self-hosted **Hatchet** (`hatchet-lite`) backed by PostgreSQL (`hatchet` DB). All task definitions, concurrency groups, idempotency policies, cron schedules, and worker pool wiring live in `packages/workflows`.

### 6.1 Durable `jobLifecycle` Workflow

Each active job is driven by a single eviction-enabled `hatchet.durableTask("jobLifecycle")`:
- **Idempotency:** `strategy: "status"` on `input.idempotencyKey` (`job:<jobId>`), guaranteeing at most one live workflow per job while allowing clean re-entry on later retry.
- **Deterministic Replay:** Every PostgreSQL read (`evaluateJobStep`), side-effect mutation (`executeJobStep`), and long-running operation (`runTurn`, `openPr`, `runChecks`) executes as a checkpointed child task. Timestamps come from `ctx.now()`.
- **Event-Driven Durable Waits:** When `nextJobStep()` returns `wait` (e.g., waiting for human answer, PR review, or CI poll interval), the workflow suspends on:
  ```ts
  await ctx.waitFor(
    Or(
      new SleepCondition(`${sleepSeconds}s`),
      new UserEventCondition("factory:job:signal", "", undefined, undefined, jobId, loopStart.toISOString()),
    ),
  );
  ```
  Operator actions (`answer`, `steer`, `stop`, `takeover`, `handback`, `merge`, `retry`), GitHub webhooks, and source polling push `factory:job:signal` with `scope: jobId`, waking the durable workflow immediately.
- **Eviction & Bounded History:** Idle waiting workflows evict from worker RAM (`evictionPolicy.ttl = "5m"`) and transparently replay on wakeup. After 150 loop iterations, `jobLifecycle` hands off to `continuation + 1` (`job:<jobId>:c<N>`) to keep durable history bounded.
- **UI Trace Link:** On startup, `onLifecycleStarted` stores `ctx.workflowRunId()` in `jobs.workflow_run_id`, enabling a direct `"Workflow trace ↗"` link in `/jobs/[id]`.

### 6.2 Worker Pools & Core Tasks

`HatchetWorkerRuntime` registers three isolated pools per `worker` process:
- **`factory-workflows`** (`durableSlots: 200`, `slots: 16`): `jobLifecycle`, `evaluateJobStep`, `executeJobStep`, `openPr`, `syncRepo`, `chatSync`, `reconcile` (`* * * * *`), `pollSources` (`*/2 * * * *`), `sweepSandboxes` (`*/10 * * * *`), `retention` (`2 * * * *`).
- **`factory-turns`** (`slots: FACTORY_MAX_CONCURRENT_JOBS`): `runTurn` (3 h timeout, 3 retries), `runChecks` (15 m timeout), `runCommand` (3 m timeout, `Priority.HIGH`, 0 retries), `connectLogin`.
- **`factory-builds`** (`slots: 1`): `buildBaseSnapshot` (global concurrency 1), `buildWarmSnapshot` (per-repo concurrency 1 via `input.payload.repo`).

---

## 7. In-Sandbox Driver & Turn Contract (`packages/driver`)

The sandbox is treated as **untrusted** and **ephemeral**; the worker and sandbox communicate strictly through typed commands and append-only files.

### 7.1 Sandbox Filesystem Layout

```text
/opt/factory/
  bin/driver.mjs          # Content-addressed Node.js ESM driver bundle
  bin/report-mcp.mjs      # Stdio MCP server for agent reporting
  setup-secrets.env       # Root-only (0600); deleted before runner starts
/workspace/
  repo/                   # Checked-out git repository (owned by runner)
  .factory-turns/<turnId>/
    input.json            # Turn prompt, harness config, spent immediately on start
    events.jsonl          # Single-writer sequentially numbered ASCII JSONL log
    control/              # Atomic control files (steer / interrupt / stop)
    report.sock           # Unix domain socket between report-mcp and driver
  .screenshots/<turnId>/  # Optional PNGs captured by agent-browser
```

### 7.2 Detached Execution & Crash Reattachment

1. **Install & Input:** `DriverHost` uploads `driver.mjs` and `report-mcp.mjs` (content-addressed, idempotent) and writes `input.json`.
2. **Detached Start (`driver.mjs start <turnId>`):** Claims a single-writer lockfile for `<turnId>` and spawns detached `driver.mjs run <turnId>` as the `runner` user.
3. **Log Following (`driver.mjs follow <turnId> --after <seq>`):** The worker reads the turn's current stream head `seq` from PostgreSQL and holds a streaming `execStream` in bounded 10-minute segments. Complete lines are micro-batched and written sequentially to stream `turn:<turnId>` at version `seq`.
4. **Zero-Loss Recovery:** If a `worker` dies mid-turn, the detached `driver.mjs run` continues running inside the Docker container. Hatchet retries `runTurn`, which reads the latest stored `seq` from PostgreSQL and resumes `driver.mjs follow --after <seq>` — zero events lost, zero events duplicated.

### 7.3 Read-Only Dashboard Inspection (`Lens`)

To keep `apps/web` completely isolated from `/var/run/docker.sock`:
- `apps/worker` exposes an internal HTTP RPC on `:4000` (bound strictly to `factory-net`, authenticated with `INTERNAL_RPC_SECRET`) serving only `/internal/health` and `/internal/lens`.
- When an engineer opens **Diff** or **Files** in the dashboard, `apps/web` calls `/internal/lens` (`diff`, `tree`, `file`).

---

## 8. Live Updates (SSE via PostgreSQL `LISTEN`/`NOTIFY`)

1. Whenever `appendEvent` or `appendTurnLines` commits in PostgreSQL (from `web` or any `worker` replica), it emits `pg_notify('factory_events', seq)`.
2. `apps/web`'s in-process `EventHub` maintains a dedicated PostgreSQL `LISTEN factory_events` connection and fans out notifications directly to subscribed SSE streams with zero polling loops.
3. Browser clients subscribe via native `EventSource`:
   - `/api/board/stream`
   - `/api/jobs/[id]/stream?after=<seq>`
   - `/api/activity/stream`

---

## 9. Security Model & Secrets Management

Even inside an internal network, **agent-generated code is treated as untrusted**.

- **Encryption at Rest:** All stored secrets in PostgreSQL are encrypted using **AES-256-GCM** with `FACTORY_ENCRYPTION_KEY`, binding table/scope as Additional Authenticated Data (AAD). Zero-downtime rotation uses `FACTORY_ENCRYPTION_KEY_PREVIOUS` + `npm run db:reseal`.
- **Credential Isolation & Secret Scanning:** GitHub write tokens, PostgreSQL credentials, `FACTORY_ENCRYPTION_KEY`, `HATCHET_CLIENT_TOKEN`, and Teams credentials never enter any sandbox container. `openPr` scans all changes and PR text for secrets, blocks `.github/` modifications, neutralizes `@mentions`/auto-close keywords, and re-encodes PNG screenshots to orphan git evidence refs.
- **Per-turn LLM Proxy (`/api/llm`):** Sandboxes receive only a short-lived, turn-scoped HMAC token pointing to `http://web:3000/api/llm/...`.

---

## 10. Deployment & Operations

### 10.1 Host Requirements
- Linux host (Ubuntu 24.04 LTS recommended) on the internal network with **Docker Engine 26+** and **Docker Compose v2**.
- Minimum recommended sizing: **4 vCPU, 8 GB RAM, 80 GB SSD** (scale CPU/RAM linearly with desired `FACTORY_MAX_CONCURRENT_JOBS`).
- **Zero inbound internet ports required.**

### 10.2 Operations, Monitoring & Backups
- **Health Checks:**
  - `GET /api/health` (`web`) and `GET /internal/health` (`worker`): lightweight PostgreSQL `SELECT 1` probes.
  - `/health` dashboard page: displays **"Workflows & Engine"** rollup (reconcile tick cadence, pending/running Hatchet tasks, PostgreSQL DB size, and **"Open Hatchet UI ↗"** link), source polling freshness, connected harnesses, active/suspended sandboxes & disk guard, and the last 90 base/warm snapshot builds.
- **Database Backups:** `scripts/backup-db.sh` runs `pg_dump -Fc` against both `factory` and `hatchet` PostgreSQL databases without stopping any containers. Always back up `FACTORY_ENCRYPTION_KEY` separately in a team password manager.
- **Upgrades:** `git pull && docker compose -f deploy/docker-compose.yml --env-file .env up -d --build`. PostgreSQL migrations run automatically under a PostgreSQL advisory lock (`pg_advisory_lock`) on startup before `web` or `worker` serves traffic.
