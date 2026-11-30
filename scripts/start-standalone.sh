#!/usr/bin/env bash
# Run the exact standalone artifact used by the production container.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# RMS_SECRET_KEY and every other setting come from the process environment —
# hosting platforms inject them there. A `.env` file is only ever read when
# RMS_ENV_FILE points at one explicitly; the implicit fallback was removed so
# startup never depends on a file the build artifact may not contain.
if [[ -n "${RMS_ENV_FILE:-}" ]]; then
  if [[ ! -f "$RMS_ENV_FILE" ]]; then
    echo "RMS_ENV_FILE is set to $RMS_ENV_FILE but no such file exists." >&2
    exit 1
  fi
  set -a
  # shellcheck disable=SC1090
  source "$RMS_ENV_FILE"
  set +a
fi

if [[ ! -f .next/standalone/server.js ]]; then
  echo "Missing .next/standalone/server.js. Run npm run build first." >&2
  exit 1
fi
# Stage static assets + schemas idempotently, without symlinks (see
# scripts/prepare-standalone.mjs). Keeps this wrapper and the Node launcher
# on one implementation so they can't drift apart.
node scripts/prepare-standalone.mjs

# standalone/server.js changes cwd to its own directory. Resolve the persistent
# database location before that happens so it can never select a traced database.
export RMS_DATA_DIR="${RMS_DATA_DIR:-$ROOT/data}"
if [[ "$RMS_DATA_DIR" != /* ]]; then export RMS_DATA_DIR="$ROOT/$RMS_DATA_DIR"; fi
if [[ -n "${RMS_DB_PATH:-}" && "$RMS_DB_PATH" != /* && "$RMS_DB_PATH" != ":memory:" ]]; then
  export RMS_DB_PATH="$ROOT/$RMS_DB_PATH"
fi
export HOSTNAME="${RMS_HOSTNAME:-0.0.0.0}"
export PORT="${PORT:-3000}"
exec node .next/standalone/server.js
