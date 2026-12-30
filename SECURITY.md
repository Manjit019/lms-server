# Security and threat model

This server holds personal data (names, emails, learning records, messages) for several
organizations at once. This document says what it defends against, how, and what it does not.

## Scope and assumptions

- **Assets:** account credentials and sessions, each organization's learning data, messages,
  certificates, uploaded files, recordings, and secrets.
- **Actors:** anonymous internet users, registered learners, instructors, organization admins,
  members of _other_ organizations, and operators.
- **Trust boundaries:** internet to Caddy; Caddy to the API; API and worker to Postgres, Redis and
  storage; browsers to LiveKit and storage using short-lived signed credentials.
- **Assumed trusted:** the server host, the operator, and the SMTP provider.

## Threats and controls

| Threat                                               | Controls                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cross-tenant data access** (the most serious risk) | `org_id` on every tenant table; forced row-level security; the app connects as a restricted role and refuses to start as a superuser or RLS-bypassing role; composite foreign keys block cross-tenant links; non-members receive 404, not 403; integration tests assert isolation per module |
| **Password guessing and credential stuffing**        | Argon2 hashing; per-email lockout (identical for unknown emails); per-IP rate limits on Redis; optional TOTP two-factor with replay protection and single-use recovery codes                                                                                                                 |
| **Session theft**                                    | 15-minute access tokens; opaque refresh tokens stored hashed, rotated on every use, with reuse detection that revokes the whole family; instant revocation through a Redis deny-list when passwords change or members are removed                                                            |
| **Privilege escalation**                             | Permission checks by name, enforced server-side on every route; instructors are limited to their own courses; last-owner protection under serializable transactions; live-room permissions are set server-side in the token                                                                  |
| **Injection**                                        | Prisma parameterization; raw SQL only through tagged templates with fixed identifiers; Zod validation on all input; spreadsheet formula injection neutralized in CSV exports                                                                                                                 |
| **Malicious uploads**                                | Size limits and a content-type allowlist; images re-encoded (metadata stripped, SVG refused); attachment disposition on downloads; private bucket with 5-minute signed URLs                                                                                                                  |
| **Account enumeration**                              | Identical sign-in errors, constant-time-style dummy hash for unknown emails, lockout keyed by the submitted string, generic reset responses                                                                                                                                                  |
| **Token abuse (reset, verification, viewer links)**  | Random, hashed, single-use, short-lived; HLS viewer links are user-bound, expire in 2 hours, and are redacted from logs                                                                                                                                                                      |
| **Forged webhooks**                                  | LiveKit signatures verified; events deduplicated; room names validated against our own format                                                                                                                                                                                                |
| **Abuse of live classes**                            | Join tokens issued only to enrolled learners and staff within a time window; bans enforced again on reconnect; chat lock and mute are server-side; recording is off by default and announced to the room                                                                                     |
| **Denial of service**                                | Rate limits, body and page-size limits, caps on streams per user and exports per person, cached playlists, isolated job queues                                                                                                                                                               |
| **Repudiation**                                      | Append-only audit log enforced by database policy (the app can add rows but never edit them; only the retention job can delete, and only rows older than 400 days)                                                                                                                           |
| **Secret exposure**                                  | Secrets only in environment, never in git or images; production refuses weak or placeholder secrets; authenticator secrets encrypted with AES-256-GCM; recovery codes stored hashed                                                                                                          |
| **Supply chain**                                     | Lockfile installs; Dependabot; `pnpm audit` in CI; container images vulnerability-scanned before release; non-root containers; only four ports exposed                                                                                                                                       |
| **Browser attacks**                                  | Bearer-token API with no cookies (so no CSRF surface); a lock-down CSP, `nosniff`, no-referrer, no-store on API responses; message and post bodies are stored as plain text and must be escaped by the frontend                                                                              |

## Known limits (not covered in v1)

- **No independent security review or penetration test has been done.** Get one before storing sensitive data about real users.
- No virus scanning of uploads.
- Two-factor is optional per user; organizations cannot require it yet. No passkeys.
- Single-server deployment: no high availability, and the host and its `.env.production` are the root of trust.
- Direct messages are not end-to-end encrypted: organization administrators and the operator can read stored data.
- No automated anomaly detection or alerting on the audit log.
- `TWO_FACTOR_KEY` cannot be rotated without re-enrolment (key versioning is planned).
- Personal-data export and erasure (GDPR-style) are not implemented.
- No WAF or DDoS protection beyond rate limits. Use your hosting provider's network protection or a CDN for public exposure.
- LiveKit TURN is not configured, so media can fail on very restrictive networks.

## Operator checklist

- [ ] `.env.production` is mode 600, backed up somewhere safe, and not in git
- [ ] Firewall allows only 22 (restricted), 80, 443, 7881/tcp, 7882/udp
- [ ] SSH uses keys only; the server gets automatic security updates
- [ ] Backups run, are copied off the server, and the restore drill passes
- [ ] `ORPHAN_SWEEP_DRY_RUN` reviewed and set to `false`
- [ ] The metrics token is set, and `/metrics` is not publicly reachable (the smoke test checks)
- [ ] An uptime monitor watches `/health/ready`

## Reporting a vulnerability

Email the maintainer privately (manjitkumar1725@gmail.com) instead of opening a public issue.
Please include steps to reproduce. Expect an acknowledgement within a few days.
