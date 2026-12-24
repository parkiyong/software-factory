#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/.env}"
COMPOSE_FILE="${COMPOSE_FILE:-$ROOT_DIR/deploy/docker-compose.yml}"

if [ ! -f "$ENV_FILE" ]; then
  echo "error: $ENV_FILE not found. Run ./scripts/init.sh first." >&2
  exit 1
fi

# Ensure postgres and hatchet-lite are running and healthy.
docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" up -d postgres hatchet-lite

echo "Waiting for Hatchet engine to report ready..."
for _ in $(seq 1 60); do
  if docker exec factory-hatchet wget -qO- http://127.0.0.1:8888/api/ready >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

# Look up the default tenant ID seeded by hatchet-lite (slug = "factory").
TENANT_ID="$(
  docker exec factory-postgres psql -U "${POSTGRES_USER:-factory}" -d hatchet -tAc \
    "SELECT id FROM \"Tenant\" WHERE slug = 'factory' LIMIT 1"
)"

if [ -z "$TENANT_ID" ]; then
  TENANT_ID="$(
    docker exec factory-postgres psql -U "${POSTGRES_USER:-factory}" -d hatchet -tAc \
      "SELECT id FROM \"Tenant\" ORDER BY \"createdAt\" ASC LIMIT 1"
  )"
fi

if [ -z "$TENANT_ID" ]; then
  echo "error: could not locate Hatchet tenant in Postgres." >&2
  exit 1
fi

TOKEN="$(
  docker exec factory-hatchet /hatchet/hatchet-admin token create \
    --config /hatchet/config \
    --tenant-id "$TENANT_ID" \
    --name "software-factory-$(date -u +%Y%m%d)" \
    --expiresIn 87600h \
  | tr -d '\r\n'
)"

if [ -z "$TOKEN" ]; then
  echo "error: failed to generate Hatchet API token." >&2
  exit 1
fi

if grep -q '^HATCHET_CLIENT_TOKEN=' "$ENV_FILE"; then
  TMP_FILE="$(mktemp)"
  awk -v tok="$TOKEN" '
    /^HATCHET_CLIENT_TOKEN=/ { print "HATCHET_CLIENT_TOKEN=" tok; next }
    { print }
  ' "$ENV_FILE" > "$TMP_FILE"
  mv "$TMP_FILE" "$ENV_FILE"
else
  printf '\nHATCHET_CLIENT_TOKEN=%s\n' "$TOKEN" >> "$ENV_FILE"
fi
chmod 600 "$ENV_FILE"

echo "Provisioned HATCHET_CLIENT_TOKEN for tenant ${TENANT_ID} in ${ENV_FILE}."
echo "Start web and worker with: docker compose -f deploy/docker-compose.yml --env-file .env up -d --build"
