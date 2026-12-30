#!/usr/bin/env bash
# Usage: ./scripts/deploy.sh [version]   e.g. ./scripts/deploy.sh v1.0.1
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env.production ] || { echo ".env.production is missing"; exit 1; }
if [ "${1:-}" != "" ]; then
  sed -i "s/^LMS_VERSION=.*/LMS_VERSION=$1/" .env.production
fi

COMPOSE="docker compose --env-file .env.production -f docker-compose.prod.yml"
set -a; source .env.production; set +a

# Storage credentials come from the environment, never from git
envsubst < docker/seaweedfs/s3config.prod.json.template > docker/seaweedfs/s3config.prod.json
chmod 600 docker/seaweedfs/s3config.prod.json

echo "Deploying ${LMS_VERSION}"
$COMPOSE pull
$COMPOSE up -d postgres redis seaweedfs
$COMPOSE run --rm migrate          # migrations first, with the owner role
$COMPOSE up -d --remove-orphans

echo "Waiting for the API to become healthy..."
for _ in $(seq 1 30); do
  if [ "$($COMPOSE ps --format '{{.Health}}' api)" = "healthy" ]; then
    echo "API is healthy"; docker image prune -f >/dev/null; exit 0
  fi
  sleep 5
done
echo "API did not become healthy. Recent logs:"; $COMPOSE logs --tail 50 api
exit 1