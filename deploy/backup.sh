#!/usr/bin/env bash
# Writes a consistent backup of everything that cannot be rebuilt:
#   <dir>/voxel-<timestamp>.sql.gz   all accounts, worlds, player profiles, arcade stats
#   <dir>/hub-<timestamp>.key        the token signing key (losing it logs everyone out)
# Run from the repo root:  deploy/backup.sh [dir]     (default ./backups)
# Cron example (daily 03:15, keep 14 days):
#   15 3 * * * cd /opt/voxel && deploy/backup.sh && find backups -mtime +14 -delete
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash on Windows must not rewrite /data/hub.key into a Windows path
cd "$(dirname "$0")/.."
DIR="${1:-backups}"; mkdir -p "$DIR"; umask 077
TS="$(date +%Y%m%d-%H%M%S)"
C="docker compose -f docker-compose.prod.yml --env-file .env"
$C exec -T db pg_dump -U voxel -d voxel --no-owner | gzip > "$DIR/voxel-$TS.sql.gz"
$C exec -T hub cat /data/hub.key > "$DIR/hub-$TS.key"
# A truncated dump (e.g. the container died mid-way) must not look like a good backup.
if ! gzip -t "$DIR/voxel-$TS.sql.gz" || [ ! -s "$DIR/hub-$TS.key" ] || ! zcat "$DIR/voxel-$TS.sql.gz" | grep -q hub_users; then
  rm -f "$DIR/voxel-$TS.sql.gz" "$DIR/hub-$TS.key"
  echo "BACKUP FAILED: output was empty or incomplete (is the stack running?)" >&2
  exit 1
fi
echo "backup ok: $DIR/voxel-$TS.sql.gz, $DIR/hub-$TS.key"
