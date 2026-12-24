# ADR 0001: Adopt PostgreSQL and Integral On-Premise Hatchet Durable Workflows

- **Status:** Accepted
- **Date:** 2026-12-24
- **Deciders:** Software Factory Engineering

## Context

Software Factory originally launched with an embedded SQLite (`node:sqlite` WAL) store for both event sourcing/projections (`@factory/db`) and a custom SQLite-native task queue (`packages/queue`), running in a 2-container Docker Compose stack (`web` + `worker`) on a single Linux host.

As we evaluated incorporating on-premise [Hatchet](https://github.com/hatchet-dev/hatchet) (MIT-licensed, Postgres-backed durable workflow and task orchestration engine), two architectural tensions emerged:

1. **Hybrid SQLite + pluggable Hatchet adds operational friction without full payoff:** Hatchet requires PostgreSQL 15+ (even in `hatchet-lite` mode). Running SQLite for `@factory/db` alongside PostgreSQL for Hatchet forces teams to operate, back up, and upgrade two separate stateful datastores while keeping `web` and `worker` anchored to a single host's local filesystem for POSIX WAL locks.
2. **A pluggable lowest-common-denominator queue interface hides Hatchet's core strengths:** Wrapping Hatchet behind a generic `TaskStarter` interface prevents using Hatchet's native durable execution (`hatchet.durableTask`, durable sleeps, event waits, eviction), per-entity concurrency (`GROUP_ROUND_ROBIN`), priority queues, worker affinity labels, and native cron triggers.

Meanwhile, Software Factory's pure domain core (`packages/core`, `packages/events`) and detached in-sandbox turn driver (`packages/driver/driver.mjs`) are already cleanly decoupled from the database and queue runtime, making a clean single-milestone cutover straightforward.

## Decision

We will migrate Software Factory in a single milestone to **PostgreSQL 15+ and integral on-premise Hatchet v1**:

1. **Clean PostgreSQL cutover for `@factory/db` (no legacy SQLite):**
   - Replace `node:sqlite` (`DatabaseSync`) with PostgreSQL 15+ (`pg` + `drizzle-orm/node-postgres`).
   - Run one PostgreSQL server hosting two isolated databases: `factory` (event store and projections) and `hatchet` (Hatchet control plane).
   - Remove all SQLite code, `DATABASE_PATH`, `task_runs`, `scheduler_locks`, `job_wakes`, `/internal/task-ping`, `/internal/task-cancel`, and `/api/internal/events-ping`. No legacy SQLite data importer will be maintained.
   - Use transactional advisory locks (`pg_advisory_xact_lock(hashtext(stream))`) for strict per-stream optimistic concurrency and native PostgreSQL `LISTEN`/`NOTIFY` (`factory_events`) for sub-10 ms SSE fan-out across stateless `web` replicas.
   - Use `@electric-sql/pglite` (`drizzle-orm/pglite`) for fast, isolated per-test PostgreSQL databases in automated tests.

2. **Integral on-premise Hatchet (`packages/queue` → `packages/workflows`):**
   - Rename `packages/queue` (`@factory/queue`) to `packages/workflows` (`@factory/workflows`).
   - Deploy on-premise `hatchet-lite` alongside `postgres:15.6` in `deploy/docker-compose.yml` (4 persistent services: `postgres`, `hatchet-lite`, `web`, `worker`), keeping Postgres and Hatchet gRPC (`:7077`) internal to `factory-net` and exposing the Hatchet dashboard UI (`:8888`) on the internal network.
   - Run 3 isolated Hatchet worker pools in `apps/worker`: `factory-workflows` (durable workflows + fast steps), `factory-turns` (bounded by `FACTORY_MAX_CONCURRENT_JOBS`), and `factory-builds` (serial snapshot builds).
   - Replace the 1-minute modulo `reconcile` tick with native Hatchet crons (`reconcile`, `pollSources`, `sweepSandboxes`, `retention`).

3. **Refactor job lifecycle into a Hatchet durable workflow (`jobLifecycle`):**
   - Replace `advanceJob` + `job_wakes` with one long-lived, eviction-enabled `hatchet.durableTask` (`jobLifecycle`) per active job.
   - Keep `packages/core`'s pure `nextJobStep(progress, nowMs)` as the single decision engine, invoked through replay-safe checkpointed child tasks (`evaluateJobStep`, `executeJobStep`, `runTurn`, `openPr`, `runChecks`) so eviction recovery and worker restarts replay deterministically from Hatchet's durable event log.
   - Wake waiting jobs immediately via Hatchet user events (`factory:job:signal`, scoped by `jobId`) combined with `SleepCondition` (`ctx.waitFor(Or(Sleep, UserEvent))`) and bound per-run durable history via continuation handoff (`MAX_ITERATIONS_PER_RUN = 150`).
   - Preserve the detached in-sandbox `driver.mjs` JSONL contract so in-flight ACP agent turns remain crash-proof across worker or Hatchet restarts.

4. **Real Hatchet engine in automated tests:**
   - Always boot a real embedded Hatchet engine (`startEmbeddedSidecar` / `HatchetEmbeddedClient`) once per `npm test` run via Vitest `globalSetup`, isolating tests with per-test `HATCHET_CLIENT_NAMESPACE` prefixes so durable workflows, event waits, idempotency collisions, and cancellations are verified against the real engine with zero Docker requirement.

## Alternatives Considered

| Alternative | Why Not Chosen |
|---|---|
| **Keep `SqliteTaskQueue` (+ small `/health` UI upgrades)** | Preserves 2-container footprint, but leaves us maintaining custom retries, scheduling, locks, and HTTP pings without replay UI, distributed traces, rate limits, priority queues, durable workflows, or a multi-host path. |
| **Hybrid SQLite + pluggable Hatchet (`QUEUE_PROVIDER=sqlite\|hatchet`)** | Forces operating two databases (SQLite + Postgres), maintains two queue implementations, and constrains orchestration to a lowest-common-denominator interface instead of Hatchet durable workflows. |
| **Restate** | Lightweight single Rust container with no external Postgres and strong Virtual Objects, but server license is BSL 1.1 (delayed open source) and uses HTTP push rather than pull-based worker slot/affinity pools. |
| **Temporal** | MIT-licensed and battle-tested, but carries a heavier self-hosted operational stack, stricter V8 workflow determinism constraints, and weaker native task-queue primitives (rate limits, priorities, worker slots). |
| **DBOS Transact** | MIT-licensed Postgres-only library with no separate orchestrator server, but lacks a self-hosted observability/replay dashboard UI (Conductor is commercial). |
| **BullMQ / pg-boss / Graphile Worker** | Pure job queues without durable execution, event waits, or full workflow replay/observability (and BullMQ adds Redis). |
| **Trigger.dev / Inngest** | Heavier self-host stack (Trigger.dev requires Postgres + Redis + runner infra) or SSPL server license and serverless-centric execution model (Inngest). |

## Consequences

### Positive
- **Single database operations:** One PostgreSQL server backs both application state (`factory`) and orchestration (`hatchet`), with unified `pg_dump` backups and no local-filesystem POSIX WAL lock constraint.
- **Full orchestration observability & control:** Built-in Hatchet UI (`:8888`) for inspecting every job lifecycle step, task payload, retry timeline, Prometheus metrics, OpenTelemetry traces, and one-click replay/cancel.
- **Simpler application code:** Eliminates `task_runs`, `scheduler_locks`, `job_wakes`, custom lease/reaper loops, `/internal/task-ping`, `/internal/task-cancel`, and `/api/internal/events-ping`.
- **Real real-time SSE scaling:** Native PostgreSQL `LISTEN`/`NOTIFY` fans out events across stateless `apps/web` replicas.
- **Multi-host readiness:** Decouples `web` from any shared volume with `worker` and positions Hatchet worker affinity labels for multi-host sandbox workers in the future.

### Negative / Tradeoffs
- **Larger baseline deployment footprint:** Moves from 2 containers (`web`, `worker`) to 4 persistent containers (`postgres`, `hatchet-lite`, `web`, `worker`), adding ~400–800 MB RAM and requiring `HATCHET_CLIENT_TOKEN` initialization (`scripts/init-hatchet-token.sh`).
- **One-time async migration cost:** Converting `@factory/db` from synchronous `node:sqlite` to async `pg` requires updating all DB helpers, Server Actions, RSC pages, API routes, worker tasks, and tests to `async`/`await`.
- **First-run test bootstrap:** The first `npm test` on a fresh machine downloads and caches the `hatchet-embedded-sidecar` binary under `~/.hatchet/embedded/` (~15–45 s once; cached thereafter).
- **Local Docker sandboxes still host-scoped:** Until a remote `SandboxProvider` (e.g., Kubernetes/Kata) or Hatchet-routed Lens is added, Docker sandboxes and Lens RPC still target the worker host running Docker.

## References

- [System Architecture](../architecture.md)
- [Hatchet Repository](https://github.com/hatchet-dev/hatchet)
- [Hatchet Self-Hosting (Hatchet Lite)](https://docs.hatchet.run/self-hosting/hatchet-lite)
- [Hatchet Durable Execution & Eviction](https://docs.hatchet.run/v1/durable-tasks)
