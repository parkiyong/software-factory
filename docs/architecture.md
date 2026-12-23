# Software Factory — System Architecture

Status: Greenfield Specification · Last updated: 2026-12-23

Companion documents:
- [prd.md](../prd.md): product requirements, user flows, scope, risks, and acceptance criteria.
- [web-design.md](web-design.md): complete dashboard UI/UX architecture, design tokens, keyboard shortcuts, and component specifications.

---

## 1. Design Principles & Deployment Model

Software Factory is a self-hosted autonomous coding-agent platform built to run on a team's **internal network** using **Docker Compose**, **Node.js 26**, and **PostgreSQL 17**.

Core architectural principles:

1. **Single writer to the outside world.** Only the `worker` service performs external mutations (GitHub pushes, PR creation, merges, reverts, issue comments, Microsoft Teams notifications) as idempotent effects. The `web` service records user intents, ingests optional webhooks, serves SSE streams, and enqueues tasks.
2. **Event-sourced durability in PostgreSQL.** Every state transition is an append-only event on a versioned stream with optimistic concurrency (`expectedVersion`). Query tables (`jobs`, `attempts`, `turns`, `merges`) are deterministic projections updated in the same transaction and rebuildable from the log (`npm run db:rebuild`).
3. **Pure domain core.** `packages/core` and `packages/events` contain zero I/O, zero network calls, and zero runtime side effects (enforced by ESLint boundary rules). All state transitions, scheduling decisions, and merge checks are pure functions.
4. **Crash-proof detached turns.** Inside every sandbox, a lightweight Node.js driver owns the ACP agent's stdio and writes sequentially numbered JSONL events to disk. The worker follows that log and persists line `seq` at stream version `seq`. **To recover from any crash, the worker reads the stream head from Postgres, never the sandbox.**
5. **Pluggable boundaries.** Sandboxes, issue trackers, chat platforms, git hosts, and operator identity sit behind typed adapter interfaces so new backends can be added without modifying the orchestration core.
6. **Outbound-only internal network friendly.** No reverse proxy, ingress tunnel, or outbound egress proxy is bundled. Polling is a first-class ingestion mechanism so the entire stack operates behind corporate firewalls with zero open inbound ports; webhook routes are available optionally for teams behind an existing internal gateway.
7. **Zero-login friction by default.** Because the dashboard lives inside a trusted internal network, no mandatory login wall is enforced. Operator attribution (for activity logs and exclusive takeover locks) comes from an optional browser-stored display handle or a trusted reverse-proxy header.

---

## 2. High-Level Component Architecture

```mermaid
flowchart LR
    subgraph External["External Cloud Services (Outbound HTTPS)"]
        GH["GitHub.com\n(GitHub App API + Issues + Git)"]
        TEAMS["Microsoft Teams\n(Workflows Webhook / Bot API)"]
        LLM["LLM Providers\n(Anthropic / Google / OpenCode / Cursor / xAI)"]
    end

    subgraph InternalHost["Internal Linux Host (Docker Compose)"]
        WEB["apps/web\nNext.js 16 (Node.js 26)\nDashboard, SSE, /api/llm,\nOptional Webhooks"]
        PG[("PostgreSQL 17\nEvent Store + Projections\nDurable Task Queue\nLISTEN / NOTIFY")]
        WORKER["apps/worker\nNode.js 26\nTask Runner + 1m Reconcile\nInternal Lens RPC"]

        subgraph Sandboxes["Local Docker Sandboxes (via SandboxProvider)"]
            SB1["Job Container\n(from factory-warm image)\ndriver.mjs ⇄ ACP Agent + report-mcp"]
            SB2["Ephemeral Container\n(checks / snapshot build / login)"]
        end
    end

    Engineer["Engineer Browser\n(Internal Network)"] -->|HTTP / SSE| WEB
    WEB <-->|SQL + LISTEN/NOTIFY| PG
    WEB -->|Authenticated Internal HTTP\n(Lens Read-Only RPC)| WORKER
    WORKER <-->|SKIP LOCKED + Leases| PG
    WORKER -->|Docker Engine API\n(Unix Socket)| SB1 & SB2
    WORKER <-->|Poll + Effects| GH
    WORKER -->|Adaptive Cards| TEAMS
    SB1 -->|API / Proxy Token| LLM
    SB1 -.->|Per-turn /api/llm| WEB
```

### Services (`deploy/docker-compose.yml`)

| Service | Runtime | Network & Privileges | Responsibilities |
|---|---|---|---|
| **`web`** | Node.js 26 + Next.js 16 (standalone) | Internal app network (`factory-net`), host port `3000` (configurable). **Never mounts Docker socket.** | Dashboard UI ([web-design.md](web-design.md)), Server Actions, SSE live streams, `/api/llm` model proxy, verified PNG screenshot route, `/health` reader, optional inbound webhook receivers (`/api/webhooks/github`, `/api/integrations/teams/messages`). |
| **`worker`** | Node.js 26 | Internal app network + Docker Engine socket (`/var/run/docker.sock` or optional `docker-socket-proxy`). | Durable task runner (`packages/queue`), 1-minute `reconcile` scheduler, job reactor (`advanceJob`), turn runner (`runTurn`), PR publisher (`openPr`), recipe checks (`runChecks`), base/warm image builds, source polling, Teams notifications, and internal read-only **Lens RPC** (`:4000`, reachable only on `factory-net`). |
| **`postgres`** | `postgres:17-alpine` | Internal app network only (no host port exposed by default); named volume `pg_data`. | Event store, materialized projections, encrypted secrets, durable task queue (`task_runs`), advisory locks, and `LISTEN`/`NOTIFY` pub-sub for live SSE and task wakeups. |

If the internal network requires a corporate proxy to reach external APIs (LLM providers, GitHub.com, Microsoft Teams, npm/Debian), standard `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY` environment variables are passed cleanly to `web`, `worker`, and sandbox containers.

---

## 3. Monorepo & Tech Stack

### Tech Stack

| Layer | Technology | Rationale |
|---|---|---|
| Runtime & Package Manager | **Node.js 26** + **npm workspaces** (`package-lock.json`) | Native workspaces, native `fetch` / `node:crypto` / TypeScript stripping, zero external package-manager bootstrap, exact dependency pins. |
| Language & Validation | **TypeScript 5** (strict) + **Zod 4** | End-to-end type safety; Zod validates every boundary (env, events, ACP payloads, recipes, webhooks, API responses). |
| Linting & Boundaries | **ESLint 9** + `typescript-eslint` | Enforces import boundaries: `core`/`events` stay pure; `driver` never imports credentials; `web` never imports Docker or external write paths. |
| Testing | **Vitest** + `@testing-library/react` | Fast unit, component, and throwaway-Postgres integration tests across all workspaces. |
| Web Frontend | **Next.js 16** (App Router) + **React 19** + **Tailwind CSS 4** + **Base UI** (`@base-ui/react`) + `motion` + `lucide-react` + `next-themes` | Server Components + Server Actions, native `ReadableStream` SSE handlers, responsive UI with dark/light mode; see [web-design.md](web-design.md). |
| Database | **PostgreSQL 17** + **Drizzle ORM** + `drizzle-kit` + **`pg`** | Type-safe schema & SQL migrations, pooled connections for `web`/`worker`, dedicated `LISTEN` client for SSE and queue wakeups. |
| Driver Bundler | **esbuild** | Compiles `driver.mjs` and `report-mcp.mjs` into two self-contained Node.js ESM bundles uploaded into sandboxes. |

### Monorepo Layout

```text
apps/
  web/                # Next.js 16 dashboard, SSE streams, /api/llm, optional webhooks
  worker/             # Durable task worker, 1m reconcile scheduler, internal Lens RPC
packages/
  core/               # Pure domain: stages, job/turn step reducers, merge policy, recipes, health
  events/             # Event registry, stream kinds, payload limits, JSONL line codec
  db/                 # Drizzle schema, migrations, event store, projections, AES-GCM sealing
  queue/              # Postgres-native durable TaskQueue (SKIP LOCKED, leases, cancel, scheduler)
  sandbox/            # Pluggable SandboxProvider interface + DockerSandboxProvider + base.sh
  driver/             # In-sandbox driver.mjs + report-mcp.mjs + ACP harness profiles + DriverHost
  git-host/           # Pluggable GitHostAdapter + GitHubAppAdapter (GitHub.com REST API)
  sources/            # Pluggable IssueSourceAdapter (Dashboard, GitHub Issues; extensible registry)
  chat/               # Pluggable ChatAdapter (Microsoft Teams Adaptive Cards + optional Bot)
  identity/           # Pluggable IdentityProvider (OpenInternalProvider + ProxyHeaderProvider)
  testing/            # In-memory & local fakes (GitHub, Teams, Sandbox, ACP) + test Postgres
deploy/
  docker-compose.yml  # 3-service production stack (web, worker, postgres)
  Dockerfile.web      # Multi-stage Node.js 26 + Next.js standalone build
  Dockerfile.worker   # Multi-stage Node.js 26 + esbuild driver bundles
scripts/
  init.sh             # Interactive .env & cryptographic secret generator
  backup-db.sh        # Compressed pg_dump backup helper
docs/
  architecture.md     # This document
  web-design.md       # Dashboard UI/UX architecture & design system specification
prd.md                # Product Requirements Document
```

---

## 4. Pluggable Provider Contracts

Every external integration is modeled as a strict TypeScript interface registered in a central registry. Adding a new backend requires implementing one adapter and registering it — zero changes to `packages/core` or the job reactor.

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
  id: SandboxId; // pre-allocated and recorded in Postgres before create()
  name: string;
  role: "job" | "checks" | "builder" | "login";
  source: { kind: "base-image"; image: string } | { kind: "snapshot"; snapshotId: SnapshotId };
  env?: Record<string, string>;
  resources?: { cpuCores?: number; memoryMb?: number; pidsLimit?: number };
}

export interface SandboxProvider {
  readonly kind: string; // e.g., "docker" | "kata" | "k8s"
  create(spec: SandboxCreateSpec): Promise<SandboxInfo>;
  get(id: SandboxId): Promise<SandboxInfo | null>;
  list(filter?: { role?: SandboxCreateSpec["role"]; status?: SandboxStatus[] }): Promise<SandboxInfo[]>;
  suspend(id: SandboxId): Promise<void>;
  resume(id: SandboxId): Promise<void>;
  terminate(id: SandboxId): Promise<void>;
  execStream(id: SandboxId, command: string, opts: ExecStreamOptions): Promise<number>;
  writeFile(id: SandboxId, path: string, data: string | Uint8Array): Promise<void>;
  readFile(id: SandboxId, path: string): Promise<Uint8Array>;
  snapshot(id: SandboxId, opts: { name: string }): Promise<SnapshotInfo>;
  getSnapshot(id: SnapshotId): Promise<SnapshotInfo | null>;
  deleteSnapshot(id: SnapshotId): Promise<void>;
  capacity(): Promise<ProviderCapacity>; // active count, max limit, host disk free %
}
```

#### First Implementation: `DockerSandboxProvider`
Talks directly to the Docker Engine REST API over `/var/run/docker.sock` (or `DOCKER_HOST`) using Node.js `http.request` over Unix domain socket (zero heavy SDK dependencies):

- **Labeling:** Every container and committed image carries `factory.managed=true`, `factory.sandbox_id=<id>`, and `factory.role=<role>`. The orphan sweeper only touches labeled resources.
- **Container Hardening:**
  - `CapDrop: ["ALL"]`, `SecurityOpt: ["no-new-privileges:true"]`
  - Configurable `NanoCpus` (default 2 cores), `Memory` (default 4 GiB), `PidsLimit` (default 512)
  - Optional `Runtime` (`SANDBOX_DOCKER_RUNTIME=runsc` for gVisor or `kata` for Kata Containers)
  - Entrypoint `["sleep", "infinity"]` so containers remain alive across multiple `exec` streams and detached driver runs.
- **Warm Snapshots (OCI Images):**
  - **Base image (`factory-base:<sha12>`):** Built from a pinned Debian/Node.js 26 image by running `packages/sandbox/provision/base.sh` (installs Node.js 26, git, `@agentclientprotocol/sdk`, Claude Code, OpenCode, Antigravity CLI, Cursor CLI, Grok Build, `chrome-headless-shell` + `agent-browser`, agent skills, unprivileged `runner` user, `/workspace`, `/opt/factory`) and committed via `POST /commit`.
  - **Warm repo image (`factory-warm:<repoHash>:<warmKey12>`):** Built from `factory-base:<sha12>` by cloning `main`, running `.factory/setup.json` install steps (using root-only setup secrets that are wiped before commit), and committing an OCI image.
  - **Fast startup:** Creating a job sandbox from a warm image uses Docker's overlayfs copy-on-write and boots in ~1–2 seconds.
- **Idle Suspend / Resume:** `suspend()` issues `docker stop -t 5` (0% CPU, 0 B RAM; container writable layer preserves `/workspace` and ACP session state on disk). `resume()` issues `docker start` (~1 s).
- **Atomic File Transfer:** `writeFile` / `readFile` use Docker's `/containers/{id}/archive` tar endpoints in memory, avoiding shell escaping issues.
- **Disk Guard & Image GC:** `capacity()` checks host filesystem free space via `fs.statfsSync`. The `reconcile` loop removes retired warm images via `deleteSnapshot()` and pauses new snapshot builds if host free space drops below `FACTORY_MIN_DISK_FREE_PCT` (default `15%`), surfacing a warning on `/health`.

### 4.2 `IssueSourceAdapter` (`packages/sources`)

Unifies ticket intake, status write-back, comment reply ingestion, and stop detection across all issue sources.

```ts
export interface IssueSourceAdapter {
  readonly kind: string; // "dashboard" | "github" | future adapters (e.g., "jira", "linear")
  readonly displayName: string;
  isConfigured(ctx: SourceContext): Promise<boolean>;

  // Optional webhook path (when org exposes an internal gateway)
  verifyAndParseWebhook?(req: RawWebhookRequest, ctx: SourceContext): Promise<SourceEvent[]>;

  // Polling-first path (zero inbound ports required)
  pollReady(ctx: SourceContext, since?: Date): Promise<IncomingTicket[]>;
  pollReplies(tickets: TrackedTicket[], ctx: SourceContext): Promise<IncomingReply[]>;
  pollStopped(tickets: TrackedTicket[], ctx: SourceContext): Promise<StoppedTicket[]>;

  // Idempotent write-back effects (called only by worker)
  announceClaim(ticket: TicketRef, jobUrl: string, ctx: SourceContext): Promise<void>;
  postStatus(ticket: TicketRef, status: StatusUpdate, ctx: SourceContext): Promise<void>;
  postQuestion(ticket: TicketRef, question: AgentQuestion, ctx: SourceContext): Promise<void>;
  markDone(ticket: TicketRef, prUrl: string, ctx: SourceContext): Promise<void>;
  markFailed(ticket: TicketRef, reason: string, ctx: SourceContext): Promise<void>;
}
```

#### Built-In Implementations (Initial Release)
1. **Dashboard Adapter (`dashboard`):** Direct intake from the Home composer with deterministic idempotency keys (`sha256(submissionId, task)`).
2. **GitHub Issues Adapter (`github`):** Uses the GitHub App installation token on GitHub.com.
   - **Intake:** Polls issues labeled `factory` (default) across enabled repositories using conditional `If-None-Match` ETags. Supports label overrides for cross-repo routing (`repo:<owner/name>`), harness (`harness:<id>`), and model (`model:<id>`).
   - **Write-back:** Posts comments containing hidden idempotency markers (`<!-- factory:event:<id> -->`) so retries never duplicate comments. Applies `factory-failed` on terminal failure and updates/closes on merge.
   - **Replies & Stop:** Detects comments authored after a `question.asked` timestamp as human answers; detects removal of the `factory` label or issue closure as a stop signal.
   - **Optional Webhook:** `/api/webhooks/github` verifies GitHub HMAC-SHA256 signatures and deduplicates deliveries on stream `delivery:github:<deliveryId>`.
3. **Extensibility:** Additional adapters (e.g., Jira Cloud, Linear) implement `IssueSourceAdapter`, register in `SourceRegistry`, and automatically participate in `pollSources`, `advanceJob` write-back effects, `/health` delivery/poll reporting, and `/settings/integrations` without modifying `packages/core`.

### 4.3 `ChatAdapter` (`packages/chat`)

Decouples team notifications and interactive chat commands from any single vendor.

```ts
export interface ChatAdapter {
  readonly kind: string; // "teams" | future adapters
  readonly displayName: string;
  isConfigured(ctx: ChatContext): Promise<boolean>;
  notifyJobEvent(event: ChatNotification, ctx: ChatContext): Promise<ChatMessageRef | null>;
  updateNotification?(ref: ChatMessageRef, event: ChatNotification, ctx: ChatContext): Promise<void>;
  handleIncomingAction?(req: RawWebhookRequest, ctx: ChatContext): Promise<ChatActionResult>;
}
```

#### First Implementation: Microsoft Teams (`teams`)
Designed for both **strict outbound-only internal networks** and **gateway-enabled interactive deployments**:

1. **Outbound Mode (Zero Inbound Ports — Default):**
   - Uses a Microsoft Teams **Workflows Webhook** (Power Automate webhook URL stored encrypted in Postgres).
   - Sends rich **Adaptive Cards (v1.5)** for job claims, agent questions (displaying options), PRs ready for review, failures, and post-merge revert alerts.
   - Every card includes `Action.OpenUrl` buttons pointing directly to `${FACTORY_PUBLIC_URL}/jobs/<id>` and `${FACTORY_PUBLIC_URL}/inbox`.
2. **Interactive Bot Mode (Optional):**
   - Configured with an Azure Bot App ID + Client Secret and messaging endpoint (`/api/integrations/teams/messages`) when routed through an existing corporate gateway.
   - Verifies Microsoft Bot Framework JWT tokens, supports `/factory <task>` commands, updates Adaptive Cards in place via `conversations/{id}/activities/{activityId}` once questions or PR reviews resolve, and accepts `Action.Execute` submissions for **Answer**, **Approve & Merge**, **Request Changes**, and **Retry**.

### 4.4 `GitHostAdapter` (`packages/git-host`)

- First implementation: **GitHub.com App** over plain `fetch` + `node:crypto` (JWT signing, HMAC-SHA256 webhook verification, zero Octokit bloat).
- Supports both one-click **GitHub App Manifest** creation and manual credential entry (App ID, Client ID, Private Key, Webhook Secret) for private networks where GitHub cannot redirect back automatically.
- Mints narrowly scoped, single-repo installation tokens per operation:
  - `clone`: `contents: read` (revoked immediately after checkout)
  - `push`: `contents: write` (used exclusively in `openPr`)
  - `pullRequests`: `pull_requests: write` (used exclusively in `openPr` / merge / revert)

### 4.5 `IdentityProvider` (`packages/identity`)

```ts
export interface Operator {
  id: string;        // e.g., "operator:alice" or "operator:local"
  displayName: string;
  source: "proxy-header" | "cookie" | "anonymous";
}

export interface IdentityProvider {
  resolve(req: RequestHeaders): Promise<Operator>;
}
```

- **Default (`OpenInternalProvider`):** Never blocks any request. Reads `X-Forwarded-User` / `Remote-User` when `FACTORY_TRUST_PROXY_HEADERS=true` (behind a corporate SSO proxy), otherwise reads an optional `factory_operator` display-name cookie set from the sidebar menu, otherwise falls back to `local-operator`.
- **No sign-in flow, no password store, no OAuth redirect loop.** All human actions are still recorded in the activity log with the resolved operator identity, and Takeover enforces a single active driver per job.

### 4.6 Coding Agent Harnesses (`packages/driver/src/bin/harness.ts`)

All five harnesses communicate with `driver.mjs` over **Agent Client Protocol (ACP)** JSON-RPC on stdin/stdout using `@agentclientprotocol/sdk`:

| Harness ID | Launch Command (inside sandbox) | Session Continuity | Auth Modes | Notes |
|---|---|---|---|---|
| **`claude`** | `claude-agent-acp` (`@agentclientprotocol/claude-agent-acp`) | `session/load` / `session/resume` | Anthropic API key (via `/api/llm` proxy or direct) or `claude setup-token` | Supports MCP injection & token usage reporting |
| **`opencode`** | `opencode acp` | `session/load` / `session/resume` | Provider API keys (env or `~/.local/share/opencode/auth.json`) or saved provider login (`opencode acp --login`) | Multi-provider model catalog; supports stdio/HTTP MCP injection & end-turn usage |
| **`antigravity`** | `agy acp --process-per-session` | `session/load` / `session/resume` | `GEMINI_API_KEY` (Google AI Studio) or Google Cloud ADC / Vertex AI (recommended for server harnesses) | Session-isolated stdio MCP server injection, live diffs & `/usage` reporting; displays provider-terms notice against consumer personal OAuth in multi-agent server setups |
| **`cursor`** | `agent --force --approve-mcps acp` | `session/load` (fallback: `resume_context`) | Cursor API key or browser sign-in link (`connectLogin`) | Checksummed Linux binary installed in base image |
| **`grok`** | `grok agent --always-approve stdio` (`@xai-official/grok`) | `session/load` (fallback: `resume_context`) | xAI API key or device-code login (`connectLogin`) | Supports MCP injection & usage reporting |

Whenever a harness does not support `session/load` for a given turn transition, the driver transparently starts a fresh ACP session seeded with a deterministic `resume_context` summary derived from Postgres turn history.

---

## 5. Data Model & Event Store (`packages/db`)

All state lives in PostgreSQL 17. There is no Redis or external cache.

### 5.1 Append-Only Event Store

Table `events`:
- `seq` (`BIGSERIAL PK`): global ordering cursor for SSE live feeds.
- `stream` (`TEXT NOT NULL`): `job:<id>`, `attempt:<job>#<n>`, `turn:<id>`, `command:<job>#<n>:<id>`, `delivery:<src>:<id>`, `repo:<owner/name>`, `settings:workspace`, `source:<kind>`, `chat:<kind>`.
- `version` (`INTEGER NOT NULL`): strictly increasing per stream (`UNIQUE (stream, version)`).
- `idempotency_key` (`TEXT UNIQUE`): guarantees every event is applied at most once.
- `type` (`TEXT NOT NULL`): strongly typed against `packages/events` registry.
- `payload` (`JSONB NOT NULL`)
- `actor` (`TEXT`): `operator:<name>`, `factory`, or `source:<kind>:<externalUser>`.
- `created_at` (`TIMESTAMPTZ NOT NULL DEFAULT now()`).

Every `appendEvent` executes inside a Postgres transaction that:
1. Checks `idempotency_key` (returns existing event on duplicate).
2. Verifies `expectedVersion` when provided (throws `VersionConflict` on race).
3. Inserts the `events` row.
4. Updates affected projection tables in the **same transaction**.
5. Calls `SELECT pg_notify('events', json_build_object('seq', seq, 'stream', stream, 'type', type)::text)` so `web` SSE listeners receive updates in <100 ms.

### 5.2 Projections & Primary Tables

| Table | Kind | Purpose |
|---|---|---|
| `jobs` | Projection | Current stage, stage cause, repo, source ref, harness/model, active attempt, driver lock (`driver`, `driver_since`), dismissed inbox item, archive timestamp. |
| `attempts` | Projection | Attempt number, branch (`factory/<KEY>-a<n>`), pre-allocated `sandbox_id`, sandbox status, PR number/URL, head SHA, recipe check summary, awake time windows. |
| `turns` | Projection | Turn kind (`initial`, `answer`, `steer`, `ci_fix`, `conflict`, `review`, `handback`), ACP session ID, status, outcome, token counts, cost USD. |
| `merges` | Projection | Merge SHA, actor (`factory` or `human`), `main_before` SHA, post-merge watch state, revert PR number. |
| `job_wakes` | Operational | Next scheduled `wake_at` and `kicked_at` per active job for fair reactor scheduling. |
| `task_runs` | Durable Queue | Postgres-native workflow task table (§6). |
| `secrets` | Primary (Encrypted) | AES-256-GCM sealed values for GitHub App, LLM harnesses, repo setup secrets, Teams webhook/bot credentials. |
| `recipes` / `repo_recipes` | Primary | Cached `.factory/setup.json` contents and warm-key hashes per repo. |
| `base_snapshots` / `warm_snapshots` | Primary | OCI image tags, build lease owner/heartbeat, build status (`building`, `ready`, `failed`, `retired`, `gone`), error details (newest 90 displayed on `/health`). |
| `heartbeats` | Primary | Latest health readings (`reconcile`, `sweep`, `disk`, `poll:<source>`) rendered on `/health`. |
| `pruned_jobs` / `pruned_turns` | Primary | Compact tombstone & spend records preserved after 90-day event retention pruning so pruned jobs are never re-claimed and `/spend` history stays accurate. |

**Deterministic Rebuild:** Running `npm run db:rebuild` truncates all projection tables and replays `events` in `seq` order, proving projections never drift from the log.

---

## 6. Postgres-Native Durable Task Queue (`packages/queue`)

Replaces external workflow engines and cron services with a lightweight, crash-safe task engine backed by PostgreSQL 17.

### 6.1 Schema

```sql
CREATE TABLE task_runs (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_name           TEXT NOT NULL,
  idempotency_key     TEXT NOT NULL UNIQUE,
  args                JSONB NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('pending','running','succeeded','failed','canceled')),
  attempt             INTEGER NOT NULL DEFAULT 0,
  max_retries         INTEGER NOT NULL DEFAULT 3,
  timeout_seconds     INTEGER NOT NULL DEFAULT 3600,
  run_after           TIMESTAMPTZ NOT NULL DEFAULT now(),
  worker_id           TEXT,
  lease_until         TIMESTAMPTZ,
  cancel_requested_at TIMESTAMPTZ,
  result              JSONB,
  last_error          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX task_runs_pending_idx ON task_runs (run_after, created_at) WHERE status = 'pending';
CREATE INDEX task_runs_lease_idx   ON task_runs (lease_until) WHERE status = 'running';
```

### 6.2 Execution Semantics

- **Enqueue (`start`):** `INSERT ... ON CONFLICT (idempotency_key) DO NOTHING` (returning the existing run ID if already enqueued), followed by `pg_notify('task_enqueued', task_name)`.
- **Fair Claiming:** The worker holds a configurable concurrency pool per task class (fast tasks like `advanceJob` never starve behind long-running `runTurn` tasks). Claims use `SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1`, incrementing `attempt` and setting `lease_until = now() + interval '60 seconds'`.
- **Lease Heartbeat:** Active handlers automatically extend `lease_until` every 20 seconds on an independent timer.
- **Crash Recovery (Zombie Reaping):** Every 30 seconds, the worker reclaims any `running` row whose `lease_until < now()`. If `attempt <= max_retries`, it returns to `pending` with exponential backoff (`5s * 2^attempt`); otherwise it transitions to `failed`.
- **Cancellation:** `cancel(runId)` immediately cancels `pending` rows or sets `cancel_requested_at = now()` and fires `pg_notify('task_cancel', runId)` to abort the active worker's `AbortController`.
- **Built-In 1-Minute Scheduler:** Inside `apps/worker`, a 60-second tick acquires `pg_try_advisory_lock(hashtext('factory:reconcile'))` (safe even if multiple workers run) and enqueues `reconcile` under idempotency key `reconcile:<epochMinute>`.

### 6.3 Core Tasks

| Task | Trigger | Behavior |
|---|---|---|
| `advanceJob` | Job wake, intent, poll finding, or webhook | Pure reactor loop (`nextJobStep`, up to 20 steps/run): dispatches/revives turns & PRs, evaluates merge decisions, executes GitHub/source effects, manages idle sandbox suspend, schedules next wake. |
| `runTurn` | `advanceJob` | Ensures sandbox is running (creating from warm image or resuming stopped container), uploads driver bundle, starts/reattaches to detached `driver.mjs`, streams numbered events into Postgres, enforces 3 h deadline. |
| `openPr` | `advanceJob` after `pr.requested` | Reads bounded change set & claimed screenshots from sandbox, runs secret & `.github/` policy checks, re-encodes PNGs to isolated git evidence ref, pushes branch & opens/updates PR via GitHub App. |
| `runChecks` | `advanceJob` on new PR head | Runs `.factory/setup.json` check commands in an isolated ephemeral container at the exact PR head SHA. |
| `runCommand` | Dashboard Command box | Runs one bounded command (120 s / 256 KiB cap) as `runner` in the job sandbox; scrubs secrets; never retried. |
| `buildBaseSnapshot` | `reconcile` / manual rebuild | Builds `factory-base:<sha12>` OCI image under a DB lease (one build per hash at a time). |
| `buildWarmSnapshot` | `syncRepo` / `reconcile` | Builds `factory-warm:<repoHash>:<warmKey12>` OCI image under a DB lease and retires the superseded image. |
| `syncRepo` | Repo add / main push / poll | Reads `.factory/setup.json` & lockfile hashes from GitHub; triggers warm build or onboarding job if recipe is missing. |
| `pollSources` | `reconcile` (every 1–5 min) | Runs `pollReady`, `pollReplies`, and `pollStopped` across configured `IssueSourceAdapter`s (GitHub Issues + any future plugins) and polls active PR checks/reviews/merges. |
| `chatSync` | Job state / Inbox changes | Sends or updates Microsoft Teams Adaptive Cards via `ChatAdapter`. |
| `connectLogin` | Settings → Harnesses | Short-lived container runs headless login/device-code flow for a harness and saves encrypted credentials. |
| `reconcile` | 1-minute scheduler | Kicks due job wakes, checks disk guard, sweeps orphan containers (every 10 m), deletes retired Docker images, triggers `pollSources`, runs hourly `retention`, updates `heartbeats`. |

---

## 7. In-Sandbox Driver & Turn Contract (`packages/driver`)

The sandbox is treated as **untrusted** and **ephemeral**; the worker and sandbox communicate strictly through typed commands and append-only files.

### 7.1 Sandbox Filesystem Layout

```text
/opt/factory/
  bin/driver.mjs          # Content-addressed Node.js 26 ESM driver bundle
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
2. **Detached Start (`driver.mjs start <turnId>`):** Claims a single-writer lockfile for `<turnId>` (idempotent: if already running, returns existing PID) and spawns detached `driver.mjs run <turnId>` as the `runner` user.
3. **ACP Session Loop:** `driver.mjs run` spawns the selected ACP harness with `report-mcp.mjs` attached as an MCP server, translates ACP updates into normalized `packages/events` records, scrubs secrets, and appends `{"v":1,"seq":N,"at":"...","type":"...","p":{...}}\n` to `events.jsonl`.
4. **Log Following (`driver.mjs follow <turnId> --after <seq>`):** The worker reads the turn's current stream head `seq` from Postgres and holds a streaming `execStream` in bounded 10-minute segments. Each complete line `seq` is written to stream `turn:<turnId>` at version `seq`.
5. **Zero-Loss Recovery:** If `worker` is `SIGKILL`ed mid-turn, the detached `driver.mjs run` continues running inside the Docker container. When `worker` restarts and reclaims the expired `task_runs` lease, it queries Postgres for the latest stored `seq` and resumes `driver.mjs follow --after <seq>` — zero events lost, zero events duplicated.

### 7.3 Read-Only Dashboard Inspection (`Lens`)

To keep `apps/web` completely isolated from `/var/run/docker.sock`:
- `apps/worker` exposes an internal HTTP RPC on `:4000` (bound strictly to `factory-net`, authenticated with `INTERNAL_RPC_SECRET`).
- When an engineer opens the **Diff** or **Files** tab in the dashboard, `apps/web` calls `worker`'s `Lens` endpoint (`diff`, `tree`, `file`).
- `worker` ensures the job container is started (`resume()` if stopped), runs a strictly read-only `driver.mjs lens <kind>` command, sanitizes control characters and redacts secrets, and returns the bounded response.

---

## 8. Live Updates (SSE)

- `apps/web` maintains a single dedicated PostgreSQL `LISTEN events` connection per Node.js process with automatic reconnect and backfill.
- Browser clients subscribe via native `EventSource`:
  - `/api/board/stream?after=<seq>`
  - `/api/jobs/[id]/stream?after=<seq>`
  - `/api/activity/stream?after=<seq>`
- On connect (or reconnect after a web restart), the route handler queries all missed rows `WHERE seq > after`, streams them in order, and then pushes live notifications from the in-process fan-out hub. Client reducers deduplicate strictly by `seq`.

---

## 9. Security Model & Secrets Management

Even inside an internal network, **agent-generated code is treated as untrusted**.

### 9.1 Encryption at Rest
- All stored secrets (GitHub App private key/webhook secret, LLM API keys & login tokens, repo setup secrets, Teams webhook/bot secrets) are encrypted using **AES-256-GCM** with `FACTORY_ENCRYPTION_KEY`.
- Each sealed blob binds its database table and column name as **Additional Authenticated Data (AAD)** (`v1.<keyId>.<nonce|tag|ciphertext>`), preventing ciphertext swapping across columns.
- **Zero-downtime key rotation:** Set `FACTORY_ENCRYPTION_KEY_PREVIOUS` + new `FACTORY_ENCRYPTION_KEY`, run `npm run db:reseal`, then remove `FACTORY_ENCRYPTION_KEY_PREVIOUS`.

### 9.2 Credential Isolation & Secret Scanning
- **Never in sandbox:** GitHub write tokens, Postgres `DATABASE_URL`, `FACTORY_ENCRYPTION_KEY`, and Teams credentials never enter any sandbox container.
- **Per-turn LLM Proxy (`/api/llm`):** When using a server-managed API key, the sandbox receives only a short-lived, turn-scoped HMAC token pointing to `http://web:3000/api/llm/...` (internal Docker network); `web` validates the turn is active and forwards the request to the provider with the real API key.
- **Setup secret isolation:** Repo setup secrets are written to a root-only file, passed solely to `.factory/setup.json` install commands, and wiped before the unprivileged `runner` user executes or before an OCI warm snapshot is committed.
- **Outbound PR gate (`openPr`):**
  1. Scans every added/modified file path, diff byte, PR title, and PR body against the turn's proxy token, credential fingerprints, and token regex patterns; rejects on match (`secret_in_changes`).
  2. Rejects any path writing or deleting under `.github/` (case-folded and Unicode-normalized) so an agent cannot modify CI workflows.
  3. Neutralizes accidental `@mentions` and auto-closing issue keywords in agent-authored PR text.
  4. Re-encodes any agent-claimed PNG screenshots from raw decoded pixels (stripping metadata/trailing payloads), scans captions, and commits them to an orphan git ref `refs/factory/evidence/<turnId>/<commit>` rather than the PR branch.

### 9.3 Target Repository CI Hygiene
Because `openPr` pushes `factory/*` branches to the target GitHub.com repository so CI runs naturally:
1. Store production deploy/release secrets in **GitHub Environments** with required reviewers.
2. Restrict secret-bearing `on: push` workflows to `main` only (never `factory/**`).
3. Keep `on: pull_request` workflows limited to read-only `GITHUB_TOKEN` permissions.

---

## 10. Deployment & Operations

### 10.1 Host Requirements
- Linux host (Ubuntu 24.04 LTS recommended) on the internal network with **Docker Engine 26+** and **Docker Compose v2**.
- Minimum recommended sizing: **4 vCPU, 8 GB RAM, 80 GB SSD** (scale CPU/RAM linearly with desired `FACTORY_MAX_CONCURRENT_JOBS`).
- Outbound HTTPS (TCP 443) to:
  - Configured LLM provider APIs (`api.anthropic.com`, `generativelanguage.googleapis.com`, OpenCode provider endpoints, Cursor, xAI)
  - `api.github.com` and `github.com`
  - Microsoft Teams webhook / Bot endpoints (if Teams is enabled)
  - Package registries during base/warm snapshot builds (or internal registry mirror).
- **Zero inbound internet ports required.**

### 10.2 Configuration (`.env`)

Generated interactively by `./scripts/init.sh` (`chmod 600 .env`):

```bash
FACTORY_PUBLIC_URL=http://factory.internal:3000
FACTORY_ENCRYPTION_KEY=<64-hex-chars>
INTERNAL_RPC_SECRET=<64-hex-chars>
POSTGRES_PASSWORD=<random>
DATABASE_URL=postgres://factory:${POSTGRES_PASSWORD}@postgres:5432/factory

# Sandbox defaults (pluggable)
SANDBOX_PROVIDER=docker
SANDBOX_DOCKER_RUNTIME=          # optional: "runsc" (gVisor) or "kata"
FACTORY_MAX_CONCURRENT_JOBS=4
FACTORY_MIN_DISK_FREE_PCT=15

# Retention
FACTORY_ARCHIVE_AFTER_DAYS=7
FACTORY_RETENTION_DAYS=90

# Optional identity header if sitting behind an internal corporate SSO proxy
FACTORY_TRUST_PROXY_HEADERS=false
```

### 10.3 Operations, Monitoring & Backups
- **Health Checks:**
  - `GET /api/health`: lightweight DB ping for container healthchecks.
  - `/health` dashboard page: displays `reconcile` tick cadence, source polling freshness (GitHub Issues + any configured plugins), active/stopped sandbox counts, host disk usage %, and the last 90 base/warm snapshot builds.
- **Database Backups:** `scripts/backup-db.sh` runs `docker compose exec -T postgres pg_dump -Fc` to a timestamped archive (compatible with host cron/systemd timers). Always back up `FACTORY_ENCRYPTION_KEY` separately in a team password manager.
- **Upgrades:** `git pull && docker compose build && docker compose up -d`. Database migrations run automatically on startup before `web` serves traffic; active agent containers continue running undisturbed and `worker` reattaches to any in-flight turns seamlessly upon restart.
