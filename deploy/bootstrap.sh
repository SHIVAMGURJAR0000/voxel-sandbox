#!/usr/bin/env bash
# Writes ./.env with freshly generated secrets.
#   deploy/bootstrap.sh play.example.com          production (HTTPS, certificate by Caddy)
#   deploy/bootstrap.sh --local [port]            local rehearsal over plain HTTP (default port 8088)
# Refuses to overwrite an existing .env: rotating secrets by accident would lock
# the hub out of its database.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -e .env ]; then echo "error: .env already exists - delete it first if you really want new secrets." >&2; exit 1; fi
[ $# -ge 1 ] || { sed -n '2,5p' "$0" >&2; exit 2; }

rand() { # 48 hex chars; openssl if present, kernel RNG otherwise
  if command -v openssl >/dev/null 2>&1; then openssl rand -hex 24; else head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; fi
}

if [ "$1" = "--local" ]; then
  PORT="${2:-8088}"
  SITE="http://localhost"; PUB="http://localhost:${PORT}"; WS="ws://localhost:${PORT}/game"
  EXTRA=$'SITE_ADDRESS=:80\nHTTP_PORT='"${PORT}"$'\nHTTPS_PORT='"$((PORT+1))"
else
  DOMAIN="$1"
  case "$DOMAIN" in http*|*/*|*:*) echo "error: give just the host name, e.g. play.example.com" >&2; exit 2;; esac
  PUB="https://${DOMAIN}"; WS="wss://${DOMAIN}/game"
  EXTRA="SITE_ADDRESS=${DOMAIN}"
fi

umask 077
cat > .env <<ENV
${EXTRA}
PUBLIC_URL=${PUB}
PUBLIC_WS_URL=${WS}
POSTGRES_PASSWORD=$(rand)
HUB_SERVER_SECRET=$(rand)
ENV
echo "wrote .env (mode 600). Start with:"
echo "  docker compose -f docker-compose.prod.yml --env-file .env up -d --build"
