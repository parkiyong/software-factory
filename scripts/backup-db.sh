#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${1:-./backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
PG_CONTAINER="${FACTORY_POSTGRES_CONTAINER:-factory-postgres}"
PG_USER="${POSTGRES_USER:-factory}"

mkdir -p "$BACKUP_DIR"

FACTORY_OUT="${BACKUP_DIR}/factory-${TIMESTAMP}.dump"
HATCHET_OUT="${BACKUP_DIR}/hatchet-${TIMESTAMP}.dump"

if [ -n "${DATABASE_URL:-}" ] && command -v pg_dump >/dev/null 2>&1; then
  pg_dump -Fc --no-owner --no-acl "$DATABASE_URL" > "$FACTORY_OUT"
  echo "Factory PostgreSQL backup written to ${FACTORY_OUT}"
  if [ -n "${HATCHET_DATABASE_URL:-}" ]; then
    pg_dump -Fc --no-owner --no-acl "$HATCHET_DATABASE_URL" > "$HATCHET_OUT"
    echo "Hatchet PostgreSQL backup written to ${HATCHET_OUT}"
  fi
  exit 0
fi

docker exec "$PG_CONTAINER" pg_dump -U "$PG_USER" -Fc --no-owner --no-acl factory > "$FACTORY_OUT"
docker exec "$PG_CONTAINER" pg_dump -U "$PG_USER" -Fc --no-owner --no-acl hatchet > "$HATCHET_OUT"
echo "Backups written to:"
echo "  - ${FACTORY_OUT}"
echo "  - ${HATCHET_OUT}"
