#!/usr/bin/env bash
# Restores the newest dump into a throwaway database and checks it. Touches nothing in production.
set -euo pipefail
BACKUP_DIR="${BACKUP_DIR:-/var/backups/lms}"
LATEST="$(ls -1t "$BACKUP_DIR"/db/*.dump | head -1)"
echo "Restoring $LATEST"

docker run -d --name lms-restore-drill -e POSTGRES_PASSWORD=drill postgres:17 >/dev/null
trap 'docker rm -f lms-restore-drill >/dev/null 2>&1' EXIT
until docker exec lms-restore-drill pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
sleep 3 # the server restarts once after initialisation

docker exec lms-restore-drill createdb -U postgres lms
docker exec -i lms-restore-drill pg_restore -U postgres -d lms --no-owner --no-privileges < "$LATEST"
docker exec lms-restore-drill psql -U postgres -d lms -c \
  "select 'users' as table, count(*) from users union all
   select 'organizations', count(*) from organizations union all
   select 'courses', count(*) from courses union all
   select 'enrollments', count(*) from enrollments;"
echo "Restore drill passed"