# Software Factory

Self-hosted autonomous coding-agent platform for internal engineering networks, built with **Node.js 22+**, **TypeScript 7**, **Oxlint**, **PostgreSQL 15+**, integral on-premise **Hatchet** durable workflows, and **Docker Compose** (four containers: `postgres`, `hatchet-lite`, `web`, `worker`).

## Documentation

- [prd.md](prd.md) — Product requirements, user flows, scope, risks, and acceptance criteria.
- [docs/architecture.md](docs/architecture.md) — System architecture, pluggable provider contracts, PostgreSQL event store & `LISTEN`/`NOTIFY` live feeds, integral Hatchet durable workflows, sandbox driver protocol, and security model.
- [docs/web-design.md](docs/web-design.md) — Dashboard design system, tokens, keyboard shortcuts, and page specifications.
- [docs/adr/0001-postgresql-and-hatchet-durable-workflows.md](docs/adr/0001-postgresql-and-hatchet-durable-workflows.md) — Architecture Decision Record for moving `@factory/db` to PostgreSQL and adopting integral Hatchet durable workflows.

## Quickstart (Internal Linux Host)

Requires Docker Engine 26+ and Docker Compose v2 on a local Linux host.

```bash
./scripts/init.sh
docker compose -f deploy/docker-compose.yml --env-file .env up -d postgres hatchet-lite
./scripts/init-hatchet-token.sh
docker compose -f deploy/docker-compose.yml --env-file .env up -d --build
```

Open `http://<your-host>:3000` (no sign-in required) and complete the guided `/setup` checklist:
1. Back up `FACTORY_ENCRYPTION_KEY`.
2. Connect your GitHub App (GitHub.com).
3. Connect at least one coding harness (Claude Code, OpenCode, Antigravity, or Cursor CLI).
4. Optionally connect Microsoft Teams (outbound Workflows webhook or Bot Framework credentials).
5. Add a repository under `/repos` and file your first job on `/`.

The self-hosted Hatchet workflow engine UI is available on `http://<your-host>:8888` (deep-linked from `/health` and `/jobs/[id]`).

## Local Development

Requires **Node.js 22+**. The test suite uses in-process `@electric-sql/pglite` and automatically boots an embedded Hatchet sidecar once per `npm test` run (no Docker required).

```bash
npm install
npm run build:driver
npm run lint
npm run typecheck
npm test
npm run build
```

## Database Operations

- **Migrations:** `npm run db:migrate` (uses `DATABASE_URL`)
- **Deterministic projection rebuild:** `npm run db:rebuild` (`--check` to verify)
- **Zero-downtime encryption key rotation:** `npm run db:reseal`
- **Online backup (`pg_dump -Fc`):** `./scripts/backup-db.sh`
