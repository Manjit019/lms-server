# Operations runbook

All commands run on the server in `/opt/lms`. Shorthand used below:

```bash
alias lms='docker compose --env-file .env.production -f docker-compose.prod.yml'
```

## Routine

| Task                      | How                                                                                                                        |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Deploy a release          | `./scripts/deploy.sh v1.0.1` (pulls, migrates, restarts, waits for health)                                                 |
| Roll back                 | `./scripts/deploy.sh <previous version>` (migrations only go forward, so keep each release compatible with the one before) |
| Check health              | `lms ps` shows health; `curl https://api.example.com/health/ready`                                                         |
| Smoke test after a deploy | from any machine: `pnpm smoke https://api.example.com`                                                                     |
| Logs                      | `lms logs -f api worker` (JSON lines; filter with `jq`)                                                                    |
| Back up now               | `./scripts/backup.sh`                                                                                                      |
| Prove backups work        | `./scripts/restore-drill.sh` (weekly by cron)                                                                              |

## Restore after a disaster

1. Stop writers: `lms stop api worker`.
2. Database, from the newest dump in `/var/backups/lms/db`:
   ```bash
   lms exec -T postgres pg_restore -U lms -d lms --clean --if-exists --no-owner < /var/backups/lms/db/lms-<stamp>.dump
   ```
3. Files, from the mirror (a deleted file may be in `/var/backups/lms/files-archive/<stamp>`):
   ```bash
   source .env.production
   docker run --rm --network lms_default \
     -e RCLONE_CONFIG_LMS_TYPE=s3 -e RCLONE_CONFIG_LMS_PROVIDER=Other \
     -e RCLONE_CONFIG_LMS_ENDPOINT=http://seaweedfs:8333 \
     -e RCLONE_CONFIG_LMS_ACCESS_KEY_ID="$S3_ACCESS_KEY" -e RCLONE_CONFIG_LMS_SECRET_ACCESS_KEY="$S3_SECRET_KEY" \
     -v /var/backups/lms/files:/data rclone/rclone sync /data "lms:$S3_BUCKET"
   ```
4. `./scripts/deploy.sh` to start everything again, then run the smoke test.

Redis is not backed up. After a restore, users may need to sign in again.

## Rotating secrets

| Secret                                  | Effect                                                                                                                                         | Procedure                                                                          |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `JWT_ACCESS_SECRET`                     | Everyone's access token stops working (they refresh automatically within 15 minutes)                                                           | Change in `.env.production`, redeploy                                              |
| `POSTGRES_PASSWORD`, `LMS_APP_PASSWORD` | None if done together                                                                                                                          | `ALTER ROLE ... PASSWORD` inside Postgres, then update `.env.production`, redeploy |
| `REDIS_PASSWORD`                        | Brief outage                                                                                                                                   | Change, redeploy all services                                                      |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY`        | Brief outage                                                                                                                                   | Change, redeploy (the deploy script regenerates the storage config)                |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Live sessions drop                                                                                                                             | Change, redeploy                                                                   |
| `METRICS_TOKEN`                         | Prometheus loses access                                                                                                                        | Change it, and update `docker/prometheus/metrics_token`                            |
| `TWO_FACTOR_KEY`                        | **Do not rotate.** Every stored authenticator secret becomes unreadable and all 2FA users are locked out. Key versioning is on the v2 roadmap. |

## Incidents

**API unhealthy.** `lms logs --tail 100 api`. A startup error naming a variable means configuration
(the production check lists every problem at once). Database or Redis errors: `lms ps`, then check
the dependency's own logs.

**Emails not arriving, exports not generating, certificates not issued.** The worker is the usual
cause: `lms ps worker` and `lms logs worker`. Check the queues in Grafana (`queue_jobs`), or run
`lms exec redis redis-cli -a "$REDIS_PASSWORD" llen bull:email:wait`.

**A user is locked out.** Sign-in locks last 15 minutes. To clear one now:
`lms exec redis redis-cli -a "$REDIS_PASSWORD" del "login:lock:<email>"`.

**Disk full.** Usually recordings or backups. `du -sh /var/lib/docker/volumes/* /var/backups/lms`.
Lower `RECORDING_RETENTION_DAYS`, delete old recordings through the API, and make sure
`ORPHAN_SWEEP_DRY_RUN=false` so streaming segments are cleaned up.

**Live classes fail to connect.** Check ports 7881/tcp and 7882/udp are open, `lms logs livekit`,
and that `LIVE_DOMAIN` resolves to the server. Participants behind strict corporate firewalls need
TURN (not configured in v1).

**Suspected compromise.** Rotate every secret above (except the 2FA key), redeploy, force password
resets for affected users, and review `GET /orgs/{orgId}/audit-log` for the period.

## Capacity notes

A 4 vCPU, 8 GB server comfortably runs the API, worker, and database for a few thousand learners,
plus one recording or stream at a time. One Egress container handles about one room at a time.
HLS audiences are served from storage directly; put a CDN in front of the storage domain beyond a few hundred viewers.
