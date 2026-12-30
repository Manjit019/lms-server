# Roadmap for v2

v1 is the server. Everything below was deliberately deferred.

## Headline features

- **AI** (provider-agnostic: hosted models, or local ones like Ollama and Whisper)
  - Provider layer with per-organization limits and cost tracking
  - Transcripts and captions from recordings, lesson summaries
  - Learning assistant, generated quizzes, adaptive paths and smarter recommendations
- **Assignments**: instructions and attachments, deadlines, file and text submissions, multiple attempts,
  late handling, grading with feedback, resubmission requests, rubrics; feeds analytics and certificates
- **Course versioning**: drafts of published courses, change history, controlled rollout to learners
- **The web client**: a frontend (learner app, instructor tools, admin console, live-class room, certificate
  verification page, SSE client using fetch because EventSource cannot send Authorization headers)

## Security and privacy

- Virus scanning for uploads (ClamAV service, hook in the upload path)
- Personal-data export and erasure
- Organization policy to require two-factor; passkeys (WebAuthn); versioned encryption keys so `TWO_FACTOR_KEY` can rotate
- Audit log export, alerting on suspicious patterns, and the remaining manual audit call sites
- Independent security review

## Learning and community

- Review replies, discussion search, rich-text message and post bodies
- Web push, notification digests, quiet hours, localized notifications
- Certificate template designer (layouts, fonts, languages), scheduled and emailed reports

## Live classes

- Recurring sessions, calendar (.ics) export, co-host roles
- Breakout rooms, whiteboard, viewer chat and Q&A for broadcasts, persistent chat
- Adaptive HLS ladder, CDN in front of storage, captions, TURN for restrictive networks
- Embedding recordings as a lesson's own video source; consent tracking for recording

## Platform

- High availability: managed Postgres and Redis, several API instances, read replica or column store for analytics
- Pinned versions for SeaweedFS, LiveKit and Egress, and a secrets manager
- Cross-tenant job scheduling index so maintenance jobs stop looping over every organization
