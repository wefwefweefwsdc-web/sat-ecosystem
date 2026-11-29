#!/bin/bash
#
# Local development, in one command: the Hono API on :3000, the Angular dev server on :4200, and
# an ngrok tunnel at the reserved domain so Telegram and Payme can call back into this machine.
#
# Open http://localhost:4200 — the dev server proxies /api, /static and /r/ to :3000
# (web/proxy.conf.json), so the app sees a single origin exactly as it does in production.
#
# The tunnel points at :3000, not :4200. Webhooks are API calls, and the dev server refuses
# requests whose Host header it does not recognise; the API does not care.
#
# Not started here:
#   Postgres      — `docker compose up -d db` in backend/, or whatever you already have on 5433.
#   ocr-service   — needs its own Python env. See ocr-service/README.md; start it only when you
#                   are working on an OCR import.

set -euo pipefail
cd "$(dirname "$0")"

PIDS=()

# macOS only: keep the machine awake while this runs. Absent everywhere else, so it is optional.
if command -v caffeinate >/dev/null 2>&1; then
  caffeinate -i -s &
  PIDS+=($!)
fi

bun run --cwd api dev &
API_PID=$!
PIDS+=("$API_PID")

bun run --cwd web start &
WEB_PID=$!
PIDS+=("$WEB_PID")

if command -v ngrok >/dev/null 2>&1; then
  ngrok http 3000 --url unpromotional-theressa-overflatly.ngrok-free.app &
  PIDS+=($!)
else
  echo "ngrok not found — skipping the tunnel (nothing but webhooks needs it)."
fi

echo
echo "  API   http://localhost:3000        (pid $API_PID)"
echo "  Web   http://localhost:4200        (pid $WEB_PID)"
echo
echo "Ctrl+C stops everything."

trap 'kill "${PIDS[@]}" 2>/dev/null; exit' INT TERM
wait
