# LMS Server

A multi-tenant learning management system backend: courses, quizzes, certificates, discussions,
messaging, analytics, gamification, and live classes with recording and streaming.

**Stack:** Node 22, TypeScript (strict), Fastify 5, Zod, Prisma 7, PostgreSQL 17 (row-level security),
Redis 7, BullMQ, SeaweedFS (S3-compatible), LiveKit, Docker Compose, GitHub Actions.

## What it does

| Area          | Highlights                                                                                                                                                                                |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accounts      | Argon2 passwords, short-lived JWTs, rotating refresh tokens with reuse detection, TOTP two-factor with recovery codes, lockout, email verification and reset, session list and revocation |
| Organizations | Multi-tenant by design, roles (owner, admin, instructor, learner), typed settings, branding                                                                                               |
| Learning      | Courses, sections, lessons, quizzes (three question types), enrollment, progress, prerequisites, previews                                                                                 |
| Catalog       | Categories, tags, weighted full-text search, filters, recommendations, reviews, optional public catalog                                                                                   |
| Learner tools | Resume, streaks, bookmarks, private notes, weekly and course goals, dashboard                                                                                                             |
| Community     | Groups, announcements, threaded discussions with moderation, direct messages with blocking and reports                                                                                    |
| Credentials   | Certificates with PDFs, QR codes, public verification, revocation, expiry                                                                                                                 |
| Insight       | Course, instructor, organization and group analytics, daily rollups, CSV and PDF exports                                                                                                  |
| Engagement    | XP, levels, badges, challenges, leaderboards with privacy controls                                                                                                                        |
| Live classes  | Scheduling, LiveKit rooms, hand raise, polls, chat lock, moderation, attendance, recording, HLS broadcast                                                                                 |
| Platform      | Notifications (in-app over SSE, email), transactional outbox, audit log, metrics                                                                                                          |

## Architecture

```mermaid
flowchart LR
  Browser -->|HTTPS| Caddy
  Caddy --> API
  Browser -->|signed URLs| Storage[(SeaweedFS)]
  Browser <-->|WebRTC| LiveKit
  API --> PG[(PostgreSQL + RLS)]
  API --> Redis[(Redis)]
  API --> Storage
  Worker --> PG
  Worker --> Redis
  Worker --> Storage
  LiveKit -->|webhooks| API
  Egress -->|recordings, HLS| Storage
  Egress --> LiveKit
```

A modular monolith. Each module under `src/modules` has routes, a service and a repository.
Every tenant table carries `org_id`, is protected by forced row-level security, and is reached
only through a restricted database role. See [SECURITY.md](SECURITY.md).

## Quick start (development)

Requirements: Node 22, pnpm, Docker Desktop.

```powershell
pnpm install
copy .env.example .env
docker compose up -d            # Postgres, Redis, SeaweedFS, Mailpit, LiveKit, Egress
pnpm db:migrate                 # applies migrations
pnpm dev                        # API on http://localhost:3000, docs at /docs
pnpm dev:worker                 # background jobs (second terminal)
```

Mail is caught by Mailpit at http://localhost:8025. On Windows PowerShell use `curl.exe`, not `curl`.

## Scripts

| Command                                         | Purpose                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| `pnpm dev`, `pnpm dev:worker`                   | API and worker with reload                                               |
| `pnpm test`                                     | Test suite (needs the dev containers; uses the `lms_test` database only) |
| `pnpm lint`, `pnpm typecheck`                   | Static checks                                                            |
| `pnpm build`, `pnpm start`, `pnpm start:worker` | Production build and run                                                 |
| `pnpm db:migrate`, `pnpm db:deploy`             | Create and apply migrations                                              |
| `pnpm docs:openapi`                             | Export `docs/openapi.json`                                               |
| `pnpm smoke <url>`                              | End-to-end check of a deployed server                                    |

## Configuration

All configuration is environment variables, validated at startup (`src/config/env.ts`).
`.env.example` documents development values, and `.env.production.example` the production set.
In production the server refuses to start with placeholder secrets, plain-HTTP URLs,
or without `TRUST_PROXY`.

## Documentation

- [Operations runbook](docs/OPERATIONS.md): deploy, roll back, back up, restore, rotate secrets, incidents
- [Security and threat model](SECURITY.md)
- [OpenAPI spec](docs/openapi.json)
- [v2 roadmap](ROADMAP-v2.md)
- [Changelog](CHANGELOG.md)

## Testing

Unit tests cover pure logic (grading, levels, CSV safety, playlist rewriting). Integration tests run
the real app against Postgres, Redis and SeaweedFS, including cross-tenant isolation checks.
GitHub Actions runs lint, types, tests and a dependency audit on every push. Tagged releases are
built, vulnerability-scanned and published as container images.
