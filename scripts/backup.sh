#!/usr/bin/env bash
# Nightly: ./scripts/backup.sh   (cron line below)
set -euo pipefail
cd "$(dirname "$0")/.."

COMPOSE="docker compose --env-file .env.production -f docker-compose.prod.yml"
set -a; source .env.production; set +a
BACKUP_DIR="${BACKUP_DIR:-/var/backups/lms}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP_DIR/db" "$BACKUP_DIR/files" "$BACKUP_DIR/files-archive"

# 1. Database: a consistent custom-format dump
$COMPOSE exec -T postgres pg_dump -U lms -Fc lms > "$BACKUP_DIR/db/lms-$STAMP.dump.tmp"
mv "$BACKUP_DIR/db/lms-$STAMP.dump.tmp" "$BACKUP_DIR/db/lms-$STAMP.dump"

# 2. Files: mirror the bucket. Files deleted or overwritten since last time are moved aside, not lost.
docker run --rm --network lms_default \
  -e RCLONE_CONFIG_LMS_TYPE=s3 -e RCLONE_CONFIG_LMS_PROVIDER=Other \
  -e RCLONE_CONFIG_LMS_ENDPOINT=http://seaweedfs:8333 \
  -e RCLONE_CONFIG_LMS_ACCESS_KEY_ID="$S3_ACCESS_KEY" -e RCLONE_CONFIG_LMS_SECRET_ACCESS_KEY="$S3_SECRET_KEY" \
  -v "$BACKUP_DIR/files:/data" -v "$BACKUP_DIR/files-archive:/archive" \
  rclone/rclone sync "lms:${S3_BUCKET:-lms-files}" /data --backup-dir "/archive/$STAMP"

# 3. Retention: 14 days of database dumps, 30 days of replaced or deleted files
find "$BACKUP_DIR/db" -name '*.dump' -mtime +14 -delete
find "$BACKUP_DIR/files-archive" -mindepth 1 -maxdepth 1 -mtime +30 -exec rm -rf {} +

# 4. Optional off-site copy (set OFFSITE_REMOTE in the environment of the cron job, e.g. "b2:my-bucket/lms")
if [ -n "${OFFSITE_REMOTE:-}" ]; then
  docker run --rm -v "$HOME/.config/rclone:/config/rclone:ro" -v "$BACKUP_DIR:/backup:ro" \
    rclone/rclone copy /backup "$OFFSITE_REMOTE"
fi
echo "Backup $STAMP finished"