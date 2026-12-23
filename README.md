# Software Factory

Self-hosted autonomous coding-agent platform for internal engineering networks, built with **Node.js 26**, **npm workspaces**, embedded **SQLite (`node:sqlite` WAL)**, and **Docker Compose** (two containers: `web` + `worker`).

## Documentation

- [prd.md](prd.md) — Product requirements, user flows, scope, risks, and acceptance criteria.
- [docs/architecture.md](docs/architecture.md) — System architecture, pluggable provider contracts, SQLite event store & durable task queue, sandbox driver protocol, and security model.
- [docs/web-design.md](docs/web-design.md) — Dashboard design system, tokens, keyboard shortcuts, and page specifications.

## Quickstart (Internal Linux Host)

Requires Docker Engine 26+ and Docker Compose v2 on a local Linux filesystem (`ext4`, `xfs`, or `btrfs` — never NFS/SMB).

```bash
./scripts/init.sh
docker compose -f deploy/docker-compose.yml up -d --build
```

Open `http://<your-host>:3000` (no sign-in required) and complete the guided `/setup` checklist:
1. Back up `FACTORY_ENCRYPTION_KEY`.
2. Connect your GitHub App (GitHub.com).
3. Connect at least one coding harness (Claude Code, OpenCode, Antigravity, or Cursor CLI).
4. Optionally connect Microsoft Teams (outbound Workflows webhook or Bot Framework credentials).
5. Add a repository under `/repos` and file your first job on `/`.

## Local Development

Requires **Node.js 26+**.

```bash
npm install
npm run build:driver
npm run lint
npm run typecheck
npm test
```

## Database Operations

- **Migrations:** `npm run db:migrate`
- **Deterministic projection rebuild:** `npm run db:rebuild` (`--check` to verify)
- **Zero-downtime encryption key rotation:** `npm run db:reseal`
- **Online hot backup:** `./scripts/backup-db.sh`
