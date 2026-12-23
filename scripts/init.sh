#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/.env}"

if ! command -v docker >/dev/null 2>&1; then
  echo "error: docker is required but not installed." >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "error: docker compose v2 is required." >&2
  exit 1
fi

generate_hex() {
  if command -v node >/dev/null 2>&1; then
    node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
  elif command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    echo "error: node or openssl is required to generate cryptographic secrets." >&2
    exit 1
  fi
}

if [ -f "$ENV_FILE" ] && [ "${FORCE:-0}" != "1" ]; then
  echo "$ENV_FILE already exists. Set FORCE=1 to overwrite."
  exit 0
fi

DEFAULT_URL="${FACTORY_PUBLIC_URL:-http://factory.internal:3000}"
if [ -t 0 ] && [ "${NON_INTERACTIVE:-0}" != "1" ]; then
  read -r -p "Internal dashboard URL [${DEFAULT_URL}]: " INPUT_URL
  PUBLIC_URL="${INPUT_URL:-$DEFAULT_URL}"
  read -r -p "Host port [3000]: " INPUT_PORT
  PORT="${INPUT_PORT:-3000}"
  read -r -p "Max concurrent jobs [4]: " INPUT_MAX
  MAX_JOBS="${INPUT_MAX:-4}"
else
  PUBLIC_URL="$DEFAULT_URL"
  PORT="${FACTORY_PORT:-3000}"
  MAX_JOBS="${FACTORY_MAX_CONCURRENT_JOBS:-4}"
fi

ENCRYPTION_KEY="$(generate_hex)"
RPC_SECRET="$(generate_hex)"

cat > "$ENV_FILE" <<EOF
FACTORY_PUBLIC_URL=${PUBLIC_URL}
FACTORY_PORT=${PORT}
FACTORY_ENCRYPTION_KEY=${ENCRYPTION_KEY}
INTERNAL_RPC_SECRET=${RPC_SECRET}
DATABASE_PATH=/data/factory.db
WEB_INTERNAL_URL=http://web:3000
WORKER_INTERNAL_URL=http://worker:4000
SANDBOX_PROVIDER=docker
SANDBOX_DOCKER_RUNTIME=${SANDBOX_DOCKER_RUNTIME:-}
SANDBOX_CPU_CORES=${SANDBOX_CPU_CORES:-2}
SANDBOX_MEMORY_MB=${SANDBOX_MEMORY_MB:-4096}
SANDBOX_PIDS_LIMIT=${SANDBOX_PIDS_LIMIT:-512}
FACTORY_MAX_CONCURRENT_JOBS=${MAX_JOBS}
FACTORY_MIN_DISK_FREE_PCT=${FACTORY_MIN_DISK_FREE_PCT:-15}
FACTORY_ARCHIVE_AFTER_DAYS=${FACTORY_ARCHIVE_AFTER_DAYS:-7}
FACTORY_RETENTION_DAYS=${FACTORY_RETENTION_DAYS:-90}
FACTORY_TRUST_PROXY_HEADERS=${FACTORY_TRUST_PROXY_HEADERS:-false}
EOF

chmod 600 "$ENV_FILE"

FREE_GB="$(df -BG "$ROOT_DIR" | awk 'NR==2 {gsub("G",""); print $4}' || echo "?")"
echo "Wrote $ENV_FILE (mode 0600). Free disk on host: ${FREE_GB} GB."
echo "Back up FACTORY_ENCRYPTION_KEY in your team password manager — losing it makes stored secrets unrecoverable."
echo "Start the stack with: docker compose -f deploy/docker-compose.yml --env-file .env up -d --build"
