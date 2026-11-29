#!/usr/bin/env bash
# Build a Railway-ready .env from the existing backend/.env.
# Keeps all secrets (JWT, API keys, etc.) identical — only swaps Postgres coordinates.
#
# Usage:
#   export TARGET_URL='postgres://USER:PASS@HOST:PORT/DBNAME'   # from Railway dashboard
#   ./scripts/env-for-railway.sh
#
# Output: backend/.env.railway  (gitignored; review before uploading to Railway)

set -euo pipefail

: "${TARGET_URL:?TARGET_URL not set — paste the Railway postgres URL first}"

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${REPO_ROOT}/backend/.env"
DEST="${REPO_ROOT}/backend/.env.railway"

[ -f "$SRC" ] || { echo "ERROR: $SRC not found"; exit 1; }

# Parse TARGET_URL into components.
# postgres://user:pass@host:port/db?sslmode=require
proto_stripped="${TARGET_URL#*://}"
creds="${proto_stripped%@*}"
hostpart="${proto_stripped#*@}"

R_USER="${creds%%:*}"
R_PASS="${creds#*:}"

R_DBPART="${hostpart#*/}"
R_HOSTPORT="${hostpart%%/*}"
R_DB="${R_DBPART%%\?*}"

R_HOST="${R_HOSTPORT%%:*}"
R_PORT="${R_HOSTPORT##*:}"
[ "$R_PORT" = "$R_HOST" ] && R_PORT="5432"

# Rewrite each POSTGRES_* line, pass everything else through unchanged.
awk -v h="$R_HOST" -v p="$R_PORT" -v u="$R_USER" -v pw="$R_PASS" -v d="$R_DB" '
  /^POSTGRES_HOST=/     { print "POSTGRES_HOST=" h; next }
  /^POSTGRES_PORT=/     { print "POSTGRES_PORT=" p; next }
  /^POSTGRES_USER=/     { print "POSTGRES_USER=" u; next }
  /^POSTGRES_PASSWORD=/ { print "POSTGRES_PASSWORD=" pw; next }
  /^POSTGRES_DB=/       { print "POSTGRES_DB=" d; next }
  { print }
' "$SRC" > "$DEST"

chmod 600 "$DEST"

echo "==> Wrote ${DEST}"
echo
echo "Diff vs source (POSTGRES_* lines only):"
diff <(grep '^POSTGRES_' "$SRC") <(grep '^POSTGRES_' "$DEST") || true
echo
echo "Reminders:"
echo "  - REDIS_URL still points to DO Valkey. If moving Redis too, update it manually."
echo "  - Upload these vars to Railway via 'railway variables set' or the dashboard."
echo "  - ${DEST} contains secrets — do not commit. (.env* is already gitignored.)"
