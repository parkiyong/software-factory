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
  HATCHET_URL="${HATCHET_DATABASE_URL:-}"
  if [ -z "$HATCHET_URL" ]; then
    # Derive the sibling `hatchet` DB URL on the same PostgreSQL host if not explicitly provided.
    HATCHET_URL="$(printf '%s' "$DATABASE_URL" | sed -E 's|^([a-zA-Z0-9+.-]+://[^/]+/)[^?]+(.*)$|\1hatchet\2|')"
    if [ -z "$HATCHET_URL" ] || [ "$HATCHET_URL" = "$DATABASE_URL" ]; then
      echo "error: HATCHET_DATABASE_URL is not set and could not be derived from DATABASE_URL." >&2
      exit 1
    fi
  fi

  pg_dump -Fc --no-owner --no-acl "$DATABASE_URL" > "$FACTORY_OUT"
  pg_dump -Fc --no-owner --no-acl "$HATCHET_URL" > "$HATCHET_OUT"
  echo "Backups written to:"
  echo "  - ${FACTORY_OUT}"
  echo "  - ${HATCHET_OUT}"
  exit 0
fi

docker exec "$PG_CONTAINER" pg_dump -U "$PG_USER" -Fc --no-owner --no-acl factory > "$FACTORY_OUT"
docker exec "$PG_CONTAINER" pg_dump -U "$PG_USER" -Fc --no-owner --no-acl hatchet > "$HATCHET_OUT"
echo "Backups written to:"
echo "  - ${FACTORY_OUT}"
echo "  - ${HATCHET_OUT}"
