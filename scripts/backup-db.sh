#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${1:-./backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET_FILE="factory-${TIMESTAMP}.db"

mkdir -p "$BACKUP_DIR"

if [ -n "${DATABASE_PATH:-}" ] && [ -f "${DATABASE_PATH}" ]; then
  SOURCE_DB="$DATABASE_PATH"
  DEST_DB="${BACKUP_DIR}/${TARGET_FILE}"
  node --input-type=module -e "
    import { DatabaseSync, backup } from 'node:sqlite';
    const src = new DatabaseSync(process.argv[1], { readOnly: true });
    await backup(src, process.argv[2]);
    src.close();
  " "$SOURCE_DB" "$DEST_DB"
  echo "Backup written to ${DEST_DB}"
  exit 0
fi

CONTAINER="${FACTORY_BACKUP_CONTAINER:-factory-worker}"
TMP_REMOTE="/tmp/${TARGET_FILE}"
docker exec "$CONTAINER" node --input-type=module -e "
  import { DatabaseSync, backup } from 'node:sqlite';
  const src = new DatabaseSync(process.env.DATABASE_PATH ?? '/data/factory.db', { readOnly: true });
  await backup(src, process.argv[1]);
  src.close();
" "$TMP_REMOTE"
docker cp "${CONTAINER}:${TMP_REMOTE}" "${BACKUP_DIR}/${TARGET_FILE}"
docker exec "$CONTAINER" rm -f "$TMP_REMOTE"
echo "Backup written to ${BACKUP_DIR}/${TARGET_FILE}"
