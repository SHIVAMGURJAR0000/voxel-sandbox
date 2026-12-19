#!/bin/sh
# Starts hub, game server and Caddy in one container and stops the whole container if any
# of them dies, so the platform restarts it cleanly. Configuration (environment):
#   DATABASE_URL        Postgres URL (Neon)                                       required
#   PUBLIC_URL          https://your-service.onrender.com  (Render sets RENDER_EXTERNAL_URL)
#   HUB_KEY_B64         base64 of 32 random bytes: signs logins. Keep it stable, or every
#                       restart logs everybody out.                              (recommended)
#   PORT                port Caddy listens on (Render sets it)
set -eu

: "${DATABASE_URL:?DATABASE_URL is not set (the Postgres connection string)}"
PUBLIC_URL="${PUBLIC_URL:-${RENDER_EXTERNAL_URL:-}}"
[ -n "$PUBLIC_URL" ] || { echo "PUBLIC_URL is not set and RENDER_EXTERNAL_URL is missing" >&2; exit 1; }
PUBLIC_URL="${PUBLIC_URL%/}"
case "$PUBLIC_URL" in
  https://*) PUBLIC_WS_URL="wss://${PUBLIC_URL#https://}/game" ;;
  http://*)  PUBLIC_WS_URL="ws://${PUBLIC_URL#http://}/game" ;;
  *) echo "PUBLIC_URL must start with http:// or https://" >&2; exit 1 ;;
esac
export PUBLIC_URL PUBLIC_WS_URL PORT="${PORT:-10000}"

# Hub <-> game server secret: both live in this container, so a fresh random one per boot is fine.
HUB_SERVER_SECRET="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
export HUB_SERVER_SECRET

if [ -n "${HUB_KEY_B64:-}" ]; then
  umask 077; printf '%s\n' "$HUB_KEY_B64" > /tmp/hub.key
else
  echo "WARNING: HUB_KEY_B64 is not set: a random signing key is used, so every restart logs all players out." >&2
fi
umask 022

pids=""
stop() { kill $pids 2>/dev/null || true; wait 2>/dev/null || true; exit "${1:-0}"; }
trap 'stop 0' TERM INT

# ---- hub (accounts, lobby, tickets) ----
HUB_ADDR=127.0.0.1:8091 HUB_KEY_FILE=/tmp/hub.key HUB_DATABASE_URL="$DATABASE_URL" \
HUB_ORIGINS="$PUBLIC_URL" GOMEMLIMIT=96MiB \
  hub -trust-proxy -hash-concurrency 1 &
pids="$pids $!"
i=0; until wget -qO- http://127.0.0.1:8091/healthz >/dev/null 2>&1; do
  i=$((i+1)); [ $i -le 90 ] || { echo "hub did not come up" >&2; stop 1; }
  kill -0 ${pids##* } 2>/dev/null || { echo "hub exited during start" >&2; stop 1; }
  sleep 1
done

# ---- game server ----
cd /app/server
HUB_URL=http://127.0.0.1:8091 MC_DATABASE_URL="$DATABASE_URL" GAME_ORIGINS="$PUBLIC_URL" \
MC_DB_CONNECT_TIMEOUT_MS=15000 NODE_OPTIONS="--max-old-space-size=${GAME_HEAP_MB:-200}" \
  node index.js --host=127.0.0.1 --port=8081 --id=main --name="Voxel Sandbox" \
    --room=MAIN --max-rooms="${GAME_MAX_ROOMS:-6}" --trust-proxy &
gpid=$!; pids="$pids $gpid"
i=0; until wget -qO- http://127.0.0.1:8081/healthz >/dev/null 2>&1; do
  i=$((i+1)); [ $i -le 120 ] || { echo "game server did not come up" >&2; stop 1; }
  kill -0 $gpid 2>/dev/null || { echo "game server exited during start" >&2; stop 1; }
  sleep 1
done

# ---- public entry point, last, so the platform's health check only passes when all is up ----
caddy run --config /etc/caddy/Caddyfile --adapter caddyfile &
pids="$pids $!"
echo "[start] up: $PUBLIC_URL (websocket $PUBLIC_WS_URL)"

# If any process dies, take the container down with it.
while :; do
  for p in $pids; do kill -0 "$p" 2>/dev/null || { echo "[start] process $p exited; stopping" >&2; stop 1; }; done
  sleep 2
done
