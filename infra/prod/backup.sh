#!/bin/sh
# dt-mail database backup (TASK-003b). Installed at /opt/dt-mail/backup.sh (root, mode 700); root crontab at 03:15:
#   15 3 * * * /opt/dt-mail/backup.sh >> /opt/dt-mail/backups/backup.log 2>&1
# Writes /opt/dt-mail/backups/dtmail-<UTC>.dump (pg_dump custom format, mode 600), keeps 14 days
# (find -mtime +13 = older than 14 full days).
# Logs only file names and sizes. Restore: docs/SERVER.md §B.5.
set -eu
umask 077

DIR=${DT_DEPLOY_DIR:-/opt/dt-mail}
PROJECT=${DT_COMPOSE_PROJECT:-dt-mail}
KEEP_DAYS=${DT_BACKUP_KEEP_DAYS:-14}
backups="$DIR/backups"
mkdir -p "$backups"

file="$backups/dtmail-$(date -u +%Y%m%dT%H%M%SZ).dump"
if ! docker exec "$PROJECT-postgres-1" pg_dump -U dtmail -d dtmail -Fc > "$file.part"; then
  rm -f "$file.part"
  echo "$(date -u +%FT%TZ) backup FAILED (pg_dump)" >&2
  exit 1
fi
[ -s "$file.part" ] || { rm -f "$file.part"; echo "$(date -u +%FT%TZ) backup FAILED (empty dump)" >&2; exit 1; }
mv "$file.part" "$file"

find "$backups" -maxdepth 1 -name 'dtmail-*.dump' -type f -mtime +"$((KEEP_DAYS - 1))" -exec rm -f {} +
echo "$(date -u +%FT%TZ) backup ok $(basename "$file") $(wc -c < "$file") bytes; kept $(find "$backups" -maxdepth 1 -name 'dtmail-*.dump' | wc -l) files"
