# Software Factory — Product Requirements Document

Status: Greenfield Specification · Last updated: 2026-12-23

Companion documents:
- [docs/architecture.md](docs/architecture.md): system components, pluggable provider contracts, SQLite WAL event store & durable task queue, sandbox driver protocol, and security model.
- [docs/web-design.md](docs/web-design.md): dashboard information architecture, visual design system, component specifications, keyboard shortcuts, and live interaction model.

---

## 1. Problem

Engineering teams that use coding agents every day want agents working through their backlog in the background so engineers return to verified pull requests instead of babysitting terminal sessions. Today that leaves teams with two poor options:

1. **Run agents on developer laptops.** Parallel sessions compete for local CPU/RAM, stop when a laptop sleeps or restarts, and remain invisible to teammates who need to inspect progress or step in.
2. **Adopt hosted third-party SaaS platforms.** Sending repository workspaces, build caches, and internal workflows to external managed runtimes introduces vendor lock-in, per-seat costs, and compliance friction for teams operating inside private networks.

In addition, when an autonomous agent hits an ambiguity or gets stuck, most tooling forces engineers to either dig through raw stdout logs or discard the session and start over.

**Software Factory solves this:** a lightweight, self-hosted, two-container stack (`web` + `worker`, backed by embedded SQLite) running on your team's internal network via Docker Compose. It picks up work from GitHub Issues, Microsoft Teams, or its own web dashboard (with a pluggable source interface ready for additional issue trackers); runs each job in an isolated local sandbox with the coding agent of your choice; survives process or container crashes without losing progress; and lets any engineer inspect, steer, or take over a job directly from the browser with zero sign-in friction.

---

## 2. Who It Is For

- **Product engineering teams (2–20 engineers)** operating on a private/internal network (corporate LAN, VPN, or internal server) who host code and issues on **GitHub.com** and collaborate in **Microsoft Teams**.
- **Solo builders and technical leads** who want a dedicated, always-on background agent server on an internal Linux host or homelab with minimal operational overhead and zero SaaS lock-in.

The deployment model is **one self-hosted factory per team** on a single internal Linux host. It is not a multi-tenant hosted SaaS.

---

## 3. Goals and Success Metrics

| Goal | Metric | Target |
|---|---|---|
| Fast internal setup | Time from cloning the repo on a Linux host with Docker to running the first job | ≤ 10 minutes |
| Zero-friction access | Steps required for an engineer on the internal network to open the dashboard and steer a job | 0 login walls; ≤ 2 clicks from board to steering |
| Crash-proof execution | Jobs lost or actions duplicated when the web server, worker, or sandbox container is killed mid-turn | 0 (proven by automated crash suite, §9) |
| Useful autonomous output | Share of well-scoped tickets ending in a merged PR with no manual code edits | ≥ 70% |
| Fast startup feedback | Time from ticket claim to first live event in the dashboard using a warm image | ≤ 15 seconds |
| Zero idle compute | CPU and memory consumed by a sandbox while waiting for human input | 0% CPU / 0 B RAM (stopped container; workspace disk preserved) |
| Cost visibility | Jobs reporting token usage and estimated model spend (where the harness reports usage) | 100% |

---

## 4. Scope

### 4.1 In Scope

#### Platform & Runtime
- **Node.js 26** and **TypeScript 5 (strict)** across the entire monorepo, managed with native **npm workspaces** (`package-lock.json`; no alternative package managers required).
- **Embedded SQLite** via Node.js 26's built-in `node:sqlite` in WAL mode — zero external database server to run, tune, or upgrade.
- **Self-hosted Docker Compose** stack (`web` + `worker` sharing a local named volume) designed for an **internal network**.
- Outbound internet connectivity is used for LLM provider APIs, GitHub.com, Microsoft Teams, and package registries (respecting standard `HTTP_PROXY` / `HTTPS_PROXY` variables if the internal network uses a corporate proxy).
- **No public ingress required:** polling is a first-class ingestion mode for GitHub Issues and PR checks/reviews so the factory works behind corporate firewalls with zero inbound ports exposed. Optional webhook endpoints are also provided for teams that route webhooks through an existing internal gateway.

#### Pluggable Architecture
Core external boundaries are defined behind clean TypeScript interfaces so teams can add or swap backends without modifying the orchestration core:
- **`SandboxProvider`** — First implementation: **Docker** (local hardened containers + OCI warm images). Extensible to Kata Containers, Firecracker, Kubernetes Pods, or remote sandbox APIs.
- **`IssueSourceAdapter`** — Built-in **Dashboard** form and **GitHub Issues** (GitHub.com). Designed as a pluggable adapter registry so external issue trackers (such as Jira, GitLab Issues, or YouTrack) can be added cleanly later without touching the pipeline.
- **`ChatAdapter`** — First implementation: **Microsoft Teams** (Adaptive Cards via outbound webhooks, plus optional interactive Bot Framework endpoint). Extensible to other chat platforms.
- **`GitHostAdapter`** — First implementation: **GitHub.com** via GitHub App (REST API, installation tokens, Git Data API pushes, PRs, checks, merges, reverts).
- **`HarnessAdapter`** — Built on the **Agent Client Protocol (ACP)** supporting **Claude Code**, **OpenCode**, **Antigravity**, and **Cursor CLI**.

#### Job Sources
- **Dashboard form:** title/task prompt with starter templates, repository selector, harness selector, and model override.
- **GitHub Issues (GitHub.com):** add the `factory` label to an issue. Questions, status updates, and PR links post as issue comments; replies resume waiting jobs; removing the label or closing the issue stops the job.
- **Microsoft Teams:**
  - Outbound notifications (works with zero inbound ports) using Adaptive Cards for job claims, agent questions, PR review requests, failures, and post-merge reverts, with deep links straight to the internal dashboard.
  - Optional interactive bot mode (`/factory` command, message action, and inline Answer / Approve & Merge buttons) when a Teams Bot messaging endpoint is routed through the organization's gateway.

#### Coding Agent Harnesses
- Unified ACP harness adapter supporting four coding agents:
  - **Claude Code** (`@agentclientprotocol/claude-agent-acp`) — API key or setup token.
  - **OpenCode** (`opencode acp`) — API key (any OpenCode-supported provider) or saved provider login.
  - **Antigravity** (`agy acp --process-per-session`) — Gemini API key (`GEMINI_API_KEY`) or Google Cloud ADC (with clear terms notice if interactive login is used).
  - **Cursor CLI** (`agent --force --approve-mcps acp`) — API key or browser sign-in link.
- Selection precedence per job: ticket label override (`harness:<id>`, `model:<id>`) > repository default > workspace default.
- All provider credentials are stored encrypted at rest in SQLite.

#### Autonomous Pipeline
- **Explicit job state machine:** `queued → triage → investigating → implementing → verifying → pr`, plus `waiting`, `merged`, and `failed`.
- **CI-fix loop:** when PR checks fail on GitHub.com, failure logs are fed back into the same agent session to fix.
- **Conflict resolution loop:** when `main` advances and conflicts with the PR branch, the agent merges `main` and resolves conflicts.
- **Review feedback loop:** "Request changes" from the dashboard, GitHub PR review, or Teams delivers comments back into the same session.
- **Retry on failure:** retries open a fresh attempt branch (`factory/<KEY>-a2`) with an optional operator note; the failed attempt's sandbox is retained for 3 days for inspection.
- **Stop protocol:** removing the source label, closing the GitHub issue, or clicking **Stop** in the dashboard stops the active turn cleanly and frees concurrency slots.

#### Merging & Safety Net
- Per-repository autonomy modes: `Off`, `Trial`, and `Merge when confident` (default).
- **Hard merge gates** apply regardless of agent confidence:
  - All required GitHub checks green at the exact PR head SHA.
  - Recipe checks verified at the PR head SHA.
  - Zero merge conflicts and clean mergeable state.
  - Required human/automated reviews present (optional per-repo review gate).
- **Post-merge watch & auto-revert:** after the factory merges a PR, it monitors checks on `main` and **automatically opens/merges a revert** if `main` turns red. If an automatic revert fails, an urgent Inbox item and Teams alert are raised.

#### Sandboxes & Repository Onboarding
- One isolated sandbox per job attempt, created from the repository's **warm OCI snapshot** for fast startup.
- Repository setup recipe at `.factory/setup.json`: runtimes, install commands, verification checks, required secret names, and warm-cache key files (e.g., lockfiles).
- **Automatic onboarding:** if an added repository lacks `.factory/setup.json`, an onboarding agent analyzes the repository and opens a PR proposing the recipe.
- Warm images rebuild automatically whenever `.factory/setup.json` or its warm-key lockfiles change on `main`.
- Auto-suspend (`docker stop`) while waiting for human input; automatic cleanup on completion and orphan sweeping + disk guard for local Docker storage.

#### Dashboard & Live Takeover
Full UI/UX specification is defined in [docs/web-design.md](docs/web-design.md). Key capabilities include:
- **Open internal access (no sign-in required):** engineers on the internal network land directly on the dashboard. An optional display handle (saved in browser storage or read from a trusted corporate proxy header such as `X-Forwarded-User`) tags actions in the activity log and shows who holds the takeover lock on a job.
- **Home composer (`/`):** centered job composer with animated status orb, time-of-day greeting, starter templates, and repository/harness/model controls.
- **Keyboard-first Inbox (`/inbox`):** single-card triage desk (`J`/`K`, `Y`/`N`, `Enter`) for agent questions, PR approvals, failures, and failed reverts, with an Inbox Zero celebration scene.
- **Jobs Workspace (`/jobs`):** unified **List** and **Board** views with filters, live spring-animated stage transitions, and a split side panel (`?job=<id>`) for instant inspection without leaving the list/board.
- **Job Detail (`/jobs/[id]`):** unified header with live metrics, takeover/hand-back controls, and 5 tabs: **Timeline** (live structured agent replay), **Diff** (split/unified code review with viewed markers, inline line comments, Request Changes, and Merge), **Files** (tree & syntax-highlighted viewer), **Command** (one-off sandbox command box with streamed, scrubbed output), and **History** (job activity log).
- **Command Palette (`⌘K` / `Ctrl+K`) & Shortcuts Sheet (`?`):** fast global navigation, job search, and action execution.
- **Activity (`/activity`), Spend (`/spend`), Health (`/health`), Repositories (`/repos`), Settings (`/settings`), and Setup (`/setup`):** full operational visibility, interactive spend charts, 90-build snapshot history bars, and guided setup.

### 4.2 Out of Scope (Non-Goals)

- **Multi-tenant SaaS, multi-host clustering, billing, or user self-registration.** Single-host internal deployment only.
- **Built-in identity provider / mandatory login wall.** Runs open on the internal network by default (optional reverse-proxy header attribution supported; full SSO/RBAC can be layered on later via the `IdentityProvider` seam).
- **Built-in TLS termination or public internet ingress.** No reverse proxy or NAT tunnel is bundled; teams place the stack on their internal LAN/VPN or behind existing corporate infrastructure.
- **Additional external issue trackers in MVP** (e.g., Jira, GitLab Issues). Only Dashboard and GitHub Issues ship initially, while `IssueSourceAdapter` keeps adding new trackers straightforward.
- **Interactive browser PTY terminal.** Dashboard steering and the Command box cover initial takeover; the Docker sandbox provider keeps room for PTY streaming later.
- **Live preview URLs for apps running inside sandboxes.**
- **Hard spend caps that kill active jobs.** Spend is tracked and displayed, not hard-enforced.
- **GitLab, Bitbucket, or non-`main` default branch auto-detection** in the initial release (the `GitHostAdapter` interface keeps room for additional Git hosts later).

---

## 5. Core User Flows

### 5.1 Initial Host Setup

1. Clone the repository on an internal Linux server with Docker Engine and Docker Compose v2 installed.
2. Run `./scripts/init.sh` (or copy `.env.example` to `.env`) to generate `FACTORY_ENCRYPTION_KEY` and `INTERNAL_RPC_SECRET`, and set `FACTORY_PUBLIC_URL` (e.g., `http://factory.internal:3000`).
3. Run `docker compose up -d`. SQLite initializes automatically on the local named volume, schema migrations run on startup, and the web dashboard and worker come online.
4. Open `FACTORY_PUBLIC_URL` in a browser — no sign-in required.
5. Complete the guided **Setup Checklist** (`/setup`):
   - Back up `FACTORY_ENCRYPTION_KEY`.
   - Create and install the **GitHub App** on GitHub.com (manifest flow or manual credentials for private networks).
   - Connect at least one **coding harness** (Claude Code, OpenCode, Antigravity, or Cursor CLI).
   - Optionally connect **Microsoft Teams** (Workflows webhook URL for outbound Adaptive Cards, plus optional Bot App credentials for interactive actions).
6. Open **Repositories** (`/repos`), add a repository from the GitHub App installation, enter any repo setup secrets, and let the factory build the warm Docker snapshot (opening an onboarding recipe PR automatically if `.factory/setup.json` is missing).

### 5.2 Job Lifecycle (End to End)

1. A teammate triggers a job by adding the `factory` label to a **GitHub** issue, using the **Home** composer (`/`), or invoking `/factory` in **Microsoft Teams**.
2. Within one poll cycle (or immediately via dashboard/webhook), the job enters `queued` on the board, and the source receives a "picked up" comment/card.
3. The worker starts a sandbox container from the repo's warm OCI image and launches the configured ACP harness with the factory playbook.
4. The agent reports stage transitions (`triage` → `investigating` → `implementing` → `verifying` → `pr`) via the in-sandbox `factory-report` MCP server; the board and live timeline update in real time.
5. When ready, the agent calls `request_pr`. The worker reads the bounded diff and optional screenshots from the sandbox, scans for leaked secrets, pushes the branch to GitHub.com via the GitHub App, and opens the PR. The agent never possesses GitHub write credentials.
6. The worker monitors GitHub PR checks and recipe checks. On check failure or merge conflict, logs/conflict details are sent back to the agent session for an automatic fix turn.
7. Under **Merge when confident**, once the agent reports confidence and all hard merge gates pass, the factory merges the PR and monitors `main`, reverting automatically if `main` breaks. Otherwise, the PR appears in the Inbox and Teams for human approval.
8. On merge, the GitHub issue closes/updates, the Teams card updates, the job container is removed, and the job archives after a configurable grace period (default 7 days).

### 5.3 Human-in-the-Loop Question

1. The agent encounters an ambiguity and calls `ask_question` with concise options.
2. The job moves to `waiting`. The question posts to GitHub Issues, Microsoft Teams (Adaptive Card), and the Dashboard Inbox.
3. The turn finishes and the worker runs `docker stop` on the job's container — 0% CPU and RAM consumed while waiting.
4. Any engineer answers via the Dashboard Inbox, a GitHub issue comment reply, or a Teams interactive card.
5. The worker runs `docker start` on the container (~1 s) and resumes the exact same ACP agent session with the human's answer.

### 5.4 Steering and Takeover

1. An engineer opens an active job in the dashboard (optionally setting their operator handle in the sidebar menu).
2. **Steer:** typing a message cancels the current turn and delivers the instruction to the same agent session.
3. **Take over:** locks the job to that operator. Auto-merge and automatic CI-fix/conflict/review turns pause. The engineer inspects the **Diff** (with inline comments and viewed markers) and **Files** tabs, runs verification commands in the **Command** box, and steers turn by turn.
4. **Hand back:** releases the driver lock. If manual commands ran or a hand-back note was provided, one steer turn runs to commit/push any workspace edits before normal pipeline automation resumes.

### 5.5 Failure and Retry

1. A job moves to `failed` if the agent gives up, a turn exceeds its 3-hour deadline, a dead turn exhausts revival attempts (4), or a hard infrastructure error exhausts its retry budget.
2. The failure reason posts to the Inbox, Teams, and the GitHub issue (labeling it `factory-failed`).
3. Clicking **Retry** (with an optional note) starts attempt `a2` on a fresh branch. The failed attempt's stopped container is kept for 3 days for post-mortem inspection via Diff/Files/Command before automatic cleanup.

---

## 6. Functional Requirements

Priority: **P0** (MVP required), **P1** (ships in initial release), **P2** (post-MVP).

### 6.1 Core Pipeline & Durability
- **P0** Strict event-sourced job state machine (`STAGE_TRANSITIONS`) stored in SQLite (WAL mode); every state change carries an idempotency key so duplicate or stale events are safely ignored.
- **P0** Durable SQLite-backed task queue (atomic `BEGIN IMMEDIATE` claiming, lease heartbeats, retries, cancellation) with zero external broker or DB server dependencies.
- **P0** One sandbox per job attempt; sandbox identifier recorded in SQLite *before* creation so orphan sweeping is guaranteed.
- **P0** Crash-proof reattachable turns: a worker crash mid-turn never loses or duplicates work; the retried worker reattaches to the sandbox driver's numbered JSONL log starting from the database stream head.
- **P0** Turn liveness watchdog: revives lost turn runs up to 4 times and enforces a 3-hour hard turn deadline without falsely killing quiet-but-alive turns.
- **P0** Stop protocol across all sources (label removal, issue closure, dashboard Stop button).
- **P1** Workspace-wide `maxInFlight` and per-repository concurrency caps.

### 6.2 Pluggable Sources & Chat Integrations
- **P0** `IssueSourceAdapter` interface supporting polling (`pollReady`, `pollReplies`, `pollStopped`), optional webhook verification/parsing, claim announcement, status write-back, and reply ingestion.
- **P0** Dashboard form adapter and **GitHub Issues** (GitHub.com) adapter.
- **P0** `ChatAdapter` interface and **Microsoft Teams** implementation: Adaptive Cards via outbound webhook (zero inbound ports), plus optional Bot Framework interactive endpoint (`/factory` command and card actions).
- **P0** Webhook deduplication by delivery ID before processing; polling backup guarantees no missed events even when inbound webhooks are disabled.
- **P1** Label-based routing for cross-repo work (`repo:<owner/name>`) and harness/model overrides (`harness:<id>`, `model:<id>`).

### 6.3 Harnesses & Agent Protocol
- **P0** Unified ACP adapter for **Claude Code**, **OpenCode**, **Antigravity**, and **Cursor CLI**.
- **P0** In-sandbox `factory-report` MCP server attached to every session (`report_stage`, `ask_question`, `request_pr`, `report_assessment`).
- **P0** Session continuity across steering, answers, review feedback, and CI fixes (falling back to a structured `resume_context` summary when a harness does not support session reload).
- **P0** Encrypted storage for API key and supported login credentials per harness.
- **P1** Per-turn token usage and spend tracking.

### 6.4 Pluggable Sandboxes & Recipes
- **P0** `SandboxProvider` interface and `DockerSandboxProvider` implementation over the Docker Engine API.
- **P0** `.factory/setup.json` recipe support (runtimes, install commands, check commands, secret names, warm-key files).
- **P0** Base and per-repo warm OCI image builds, automatically rebuilt on recipe or lockfile changes on `main`.
- **P0** Idle container stop/start lifecycle, orphan container sweeper, retired image garbage collection, and host disk-usage guard.
- **P1** Automatic onboarding agent that generates `.factory/setup.json` and opens a recipe PR when missing.

### 6.5 Merging & Quality Gates
- **P0** Autonomy modes (`Off`, `Trial`, `Merge when confident`) plus mandatory hard merge gates.
- **P0** Post-merge `main` watch with automatic revert on failure and Inbox/Teams escalation if revert fails.
- **P1** Optional per-repo required reviewer / automated review gate.

### 6.6 Dashboard, Takeover & Operations
- **P0** Zero-login internal dashboard implementing the full specification in [docs/web-design.md](docs/web-design.md): Home composer, keyboard-first Inbox, List/Board Jobs workspace with split panel, Job Detail (Timeline, Diff review, Files, Command, History), Command Palette (`⌘K`/`Ctrl+K`), Activity, Spend, Health, Repositories, Settings, and Setup.
- **P0** AES-256-GCM encryption at rest for all stored secrets (provider credentials, repo secrets, GitHub App private key, Teams secrets) using `FACTORY_ENCRYPTION_KEY`, with key-rotation support.
- **P1** Verified PNG screenshot evidence attached to PRs via isolated git refs.

---

## 7. Non-Functional Requirements

- **Durability:** Any single component (`web`, `worker`, or a sandbox container) can be `SIGKILL`ed at any instant without losing or duplicating a job, turn event, PR, merge, or source comment.
- **Security (Defense in Depth):**
  - The sandbox never receives GitHub write credentials, database files, or `FACTORY_ENCRYPTION_KEY`.
  - Repo setup secrets are isolated to root-only setup execution before the unprivileged `runner` user starts.
  - All PR diffs, titles, bodies, screenshots, and command outputs are scanned/scrubbed for secret leakage before leaving the sandbox or posting to GitHub.
  - Sandbox containers drop all Linux capabilities (`--cap-drop=ALL`), disable privilege escalation (`no-new-privileges`), enforce CPU/RAM/PID limits, and support optional kernel-isolated runtimes (`runsc` / `kata`).
- **Network & Ops Simplicity:** Works out-of-the-box on an internal network with **outbound-only** internet access (LLM APIs, GitHub.com, Microsoft Teams, package registries). Zero required inbound ports, zero external database server, zero bundled reverse proxy or tunnel.
- **Idle Efficiency:** Waiting jobs consume 0% CPU and 0 B RAM (stopped Docker containers).
- **Performance:** First live event ≤ 15 s from a warm OCI image; dashboard SSE latency ≤ 1 s.
- **Accessibility & Craft:** WCAG AA 4.5:1 text contrast across light and dark themes, full keyboard operability with centralized shortcut discovery (`?`), and complete `prefers-reduced-motion` support.
- **Testability:** Pure domain logic (`core`, `events`) tested with zero I/O; in-memory/temp-file SQLite + fakes for GitHub, Teams, Sandbox, and ACP enable full end-to-end pipeline and crash tests in CI with zero Docker or network dependencies.
- **Retention:** Finished jobs archive after 7 days and prune after 90 days (configurable via `FACTORY_ARCHIVE_AFTER_DAYS` and `FACTORY_RETENTION_DAYS`), while preserving compact spend history.

---

## 8. Key Risks and Mitigations

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | Host disk exhaustion from Docker OCI layers and stopped job containers | New builds or jobs fail if host fills up | Built-in **Disk Guard** pauses snapshot builds below configurable free-space threshold (default 15%), automatic retired image GC, 3-day TTL on failed job containers, and disk telemetry on `/health` |
| R2 | Container escape on shared Linux kernel | Untrusted agent code could target host | Hardened Docker defaults (`--cap-drop=ALL`, `no-new-privileges`, non-root `runner`, CPU/RAM/PID caps), `web` never mounts Docker socket, and first-class `SANDBOX_DOCKER_RUNTIME=runsc\|kata` option |
| R3 | SQLite WAL write contention or unsafe network-filesystem mounting | `SQLITE_BUSY` errors or WAL corruption on NFS/SMB | `journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout=10000`, `BEGIN IMMEDIATE` writes, 50 ms micro-batching for turn event ingestion, and startup/doc guard requiring a local Linux volume (never NFS/SMB) |
| R4 | Polling latency & API rate limits on internal-only networks | Slower reaction to GitHub updates or API throttling | Adaptive polling intervals (30–60 s for active PRs/waiting jobs, 2–5 m for issue intake) using conditional `ETag`/`If-None-Match` headers; optional webhooks supported when gateway exists |
| R5 | ACP harness headless quirks across 4 agents (session reload, MCP injection, cancellation, usage reporting) | Inconsistent steering or cost reporting | Dedicated per-harness launch profiles in `packages/driver`, fallback `resume_context` summary when session reload is unsupported, and per-harness integration tests |
| R6 | Provider terms for headless/server usage (especially subscription vs. API keys) | Account suspension or auth failures | API key / cloud ADC promoted as primary auth mode for server harnesses (e.g., `GEMINI_API_KEY` / Vertex ADC for Antigravity, provider API keys for OpenCode/Claude/Cursor), with clear provider-terms notices in `/settings/harnesses` |
| R7 | Single-host SQLite file loss or lost encryption key | Loss of job history and inability to decrypt stored tokens | Documented `scripts/backup-db.sh` hot online SQLite backup routine, explicit encryption-key backup step in `/setup`, and `npm run db:reseal` key rotation tooling |
| R8 | Unauthenticated internal dashboard coordination | Accidental setting changes or conflicting edits on shared LAN | Exclusive single-driver takeover lock with visible operator handle, full activity audit log, optional trusted-proxy header (`X-Forwarded-User`) support, and pluggable `IdentityProvider` seam for future RBAC |

---

## 9. Acceptance Criteria

The system is production-ready when all of the following pass against a target demo repository on GitHub.com:

1. **Crash suite:** `SIGKILL`ing `worker`, `web`, and active sandbox containers at every stage boundary and mid-turn completes every job with zero lost events and zero duplicate comments, PRs, or merges.
2. **Polling & webhook chaos:** Duplicate, out-of-order, and dropped webhooks are safely absorbed; running with **webhooks completely disabled** (pure internal polling mode) drives GitHub Issues tickets end-to-end within polling SLAs.
3. **All four harnesses:** Claude Code, OpenCode, Antigravity, and Cursor CLI each complete a ticket to a merged PR on the demo repository.
4. **Wait and resume:** A job asks a question, its container stops (`0%` CPU/RAM), an answer arrives 24 hours later (via Dashboard, GitHub comment, or Teams), and the same agent session resumes and completes the PR.
5. **Takeover:** An engineer steers an active turn, takes over the job, reviews the Diff with inline comments, runs a command in the Command box, hands back, and the job merges cleanly.
6. **Auto-revert:** A merged PR that breaks `main` CI is automatically reverted, and a simulated revert failure raises an Inbox + Teams alert.
7. **Clean internal host deploy:** Starting from a fresh Ubuntu 24.04 machine with Docker on an internal network (outbound-only), running setup and `docker compose up -d` reaches the first running job in ≤ 10 minutes.
