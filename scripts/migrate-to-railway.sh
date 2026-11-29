#!/usr/bin/env bash
# Migrate DO Postgres (sat-db) -> Railway Postgres.
#
# Usage:
#   export SOURCE_URL="$(doctl databases connection 1a07796e-f9e0-4113-b7a6-2bb9a34e6a41 --format URI --no-header)"
#   export TARGET_URL='postgres://...railway...'   # from Railway dashboard, do NOT commit
#   ./scripts/migrate-to-railway.sh
#
# Requires libpq client tools (pg_dump, pg_restore, psql) >= target server version.

set -euo pipefail

export PATH="/opt/homebrew/opt/libpq/bin:$PATH"

: "${SOURCE_URL:?SOURCE_URL not set — see usage comment at top of file}"
: "${TARGET_URL:?TARGET_URL not set — see usage comment at top of file}"

STAMP=$(date +%Y%m%d-%H%M%S)
DUMP_DIR="$(cd "$(dirname "$0")/.." && pwd)/backups"
DUMP="${DUMP_DIR}/sat-db-${STAMP}.dump"
mkdir -p "$DUMP_DIR"

echo "==> pg_dump version: $(pg_dump --version)"
echo "==> Source server version: $(psql "$SOURCE_URL" -tAc 'SHOW server_version;')"
echo "==> Target server version: $(psql "$TARGET_URL" -tAc 'SHOW server_version;')"
echo

echo "==> [1/4] Dumping source -> ${DUMP}"
pg_dump \
  --format=custom \
  --no-owner \
  --no-acl \
  --verbose \
  --file="$DUMP" \
  "$SOURCE_URL"

DUMP_SIZE=$(du -h "$DUMP" | awk '{print $1}')
echo "==> Dump complete: ${DUMP_SIZE}"
echo

echo "==> [2/4] Checking target state"
TABLE_COUNT=$(psql "$TARGET_URL" -tAc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';")
if [ "$TABLE_COUNT" -gt 0 ]; then
  echo "    Target has ${TABLE_COUNT} existing tables in public schema."
  read -r -p "    Drop & replace with --clean --if-exists? Type 'yes' to continue: " CONFIRM
  [ "$CONFIRM" = "yes" ] || { echo "Aborted."; exit 1; }
fi
echo

echo "==> [3/4] Restoring to target"
pg_restore \
  --clean --if-exists \
  --no-owner --no-acl \
  --exit-on-error \
  --verbose \
  --dbname="$TARGET_URL" \
  "$DUMP"
echo

echo "==> [4/4] Row-count verification"
TABLES=$(psql "$SOURCE_URL" -tAc \
  "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name;")
printf "  %-35s %12s %12s %s\n" "TABLE" "SOURCE" "TARGET" "STATUS"
printf "  %-35s %12s %12s %s\n" "-----" "------" "------" "------"
MISMATCH=0
while IFS= read -r T; do
  [ -z "$T" ] && continue
  SRC=$(psql "$SOURCE_URL" -tAc "SELECT count(*) FROM \"$T\";" 2>/dev/null || echo "ERR")
  DST=$(psql "$TARGET_URL" -tAc "SELECT count(*) FROM \"$T\";" 2>/dev/null || echo "ERR")
  if [ "$SRC" = "$DST" ]; then
    STATUS="ok"
  else
    STATUS="MISMATCH"
    MISMATCH=$((MISMATCH + 1))
  fi
  printf "  %-35s %12s %12s %s\n" "$T" "$SRC" "$DST" "$STATUS"
done <<< "$TABLES"
echo

if [ "$MISMATCH" -gt 0 ]; then
  echo "==> WARNING: ${MISMATCH} tables have row-count mismatches. Review above."
  exit 2
fi

echo "==> Done. Dump retained at ${DUMP}"
echo "    Next: update backend .env with the Railway DATABASE_URL (see scripts/env-for-railway.sh)"
