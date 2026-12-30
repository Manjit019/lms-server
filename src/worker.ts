import pino from 'pino';
import { createPrisma } from './infra/db/prisma.js';
import type { JobContext } from './jobs/context.js';
import { createS3Storage } from './infra/storage/storage.js';
import { env } from './config/env.js';
import { createSmtpMailer } from './infra/mail/mailer.js';
import { Queue, Worker } from 'bullmq';
import type {
  EmailChangeJob,
  GenerateReportJob,
  PasswordResetJob,
  VerifyEmailJob,
} from './infra/queue/queues.js';
import { QUEUE_NAMES, redisConnection } from './infra/queue/queues.js';
import { sendVerifyEmail } from './jobs/handlers/send-verify-email.js';
import { sendPasswordReset } from './jobs/handlers/send-password-reset.js';
import { cleanupTokens } from './jobs/handlers/cleanup-tokens.js';
import { sweepOrphanFiles } from './jobs/handlers/sweep-orphan-files.js';
import { sendEmailChange } from './jobs/handlers/send-email-change.js';
import { Redis } from 'ioredis';
import { startLoop } from './jobs/loop.js';
import { dispatchPendingEvents } from './jobs/handlers/dispatch-events.js';
import { deliverPendingEmails } from './jobs/handlers/deliver-notification-emails.js';
import { pruneHistory } from './jobs/handlers/prune-history.js';
import { reconcileRatings } from './jobs/handlers/reconcile-ratings.js';
import { remindCourseGoals } from './jobs/handlers/remind-course-goals.js';
import { computeDailyStats } from './jobs/handlers/compute-daily-stats.js';
import { pruneExports } from './jobs/handlers/prune-exports.js';
import { generateReport } from './jobs/handlers/generate-report.js';
import { awardGamification } from './jobs/handlers/award-gamification.js';
import { liveMaintenance } from './jobs/handlers/live-maintenance.js';
import { pruneRecordings } from './jobs/handlers/prune-recordings.js';
import { pruneAudit } from './jobs/handlers/prune-audit.js';
import { assertProductionConfig } from './config/production-check.js';

assertProductionConfig();

const log = pino({
  level: env.LOG_LEVEL,
  ...(env.NODE_ENV === 'development' && {
    transport: { target: 'pino-pretty' },
  }),
});

const prisma = await createPrisma();

const ctx: JobContext = {
  prisma,
  log,
  storage: createS3Storage({
    endpoint: env.S3_ENDPOINT,
    publicEndpoint: env.S3_PUBLIC_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKeyId: env.S3_ACCESS_KEY,
    secretAccessKey: env.S3_SECRET_KEY,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
  }),
  mailer: createSmtpMailer({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
    from: env.MAIL_FROM,
  }),
};

const redis = new Redis(env.REDIS_URL);

// The worker has no HTTP port, so it reports it is alive by refreshing a key;
// the container health check reads it.
const updateHeartbeat = () => redis.set('worker:heartbeat', String(Date.now()), 'EX', 45);

void updateHeartbeat();

const heartbeat = setInterval(() => {
  void updateHeartbeat().catch((err) => {
    log.error({ err }, 'Worker heartbeat failed');
  });
}, 15_000);

const stopDispatcher = startLoop(
  'event-dispatcher',
  () => dispatchPendingEvents({ prisma, redis, log }),
  log,
);
const stopEmailDelivery = startLoop(
  'notification-emails',
  () => deliverPendingEmails({ prisma, mailer: ctx.mailer, log }),
  log,
);

const emailWorker = new Worker(
  QUEUE_NAMES.email,
  async (job) => {
    switch (job.name) {
      case 'verify-email':
        return sendVerifyEmail(ctx, job.data as VerifyEmailJob);
      case 'password-reset':
        return sendPasswordReset(ctx, job.data as PasswordResetJob);
      case 'email-change':
        return sendEmailChange(ctx, job.data as EmailChangeJob);
      default:
        throw new Error(`Unknown email job: ${job.name}`);
    }
  },
  { connection: redisConnection('worker'), concurrency: 5 },
);

const reportWorker = new Worker(
  QUEUE_NAMES.reports,
  async (job) => generateReport(ctx, job.data as GenerateReportJob),
  { connection: redisConnection('worker'), concurrency: 2 },
);

const maintenanceWorker = new Worker(
  QUEUE_NAMES.maintenance,
  async (job) => {
    switch (job.name) {
      case 'cleanup-tokens':
        return cleanupTokens(ctx);
      case 'sweep-orphan-files':
        return sweepOrphanFiles(ctx);
      case 'prune-history':
        return pruneHistory(ctx);
      case 'reconcile-ratings':
        return reconcileRatings(ctx);
      case 'remind-course-goals':
        return remindCourseGoals(ctx);
      case 'compute-daily-stats':
        return computeDailyStats(ctx);
      case 'prune-exports':
        return pruneExports(ctx);
      case 'award-gamification':
        return awardGamification(ctx);
      case 'live-maintenance':
        return liveMaintenance(ctx);
      case 'prune-recordings':
        return pruneRecordings(ctx);
      case 'prune-audit':
        return pruneAudit(ctx);

      default:
        throw new Error(`Unknown maintenance job: ${job.name}`);
    }
  },
  { connection: redisConnection('worker'), concurrency: 1 },
);

for (const worker of [emailWorker, reportWorker, maintenanceWorker]) {
  worker.on('completed', (job) => log.info({ jobId: job.id, name: job.name }, 'Job completed'));
  worker.on('failed', (job, err) =>
    log.error({ jobId: job?.id, name: job?.name, attempt: job?.attemptsMade, err }, 'Job failed'),
  );
  worker.on('error', (err) => log.error({ err }, 'Worker error'));
}

// Recurring jobs. upsertJobScheduler is idempotent, so running it on every start is safe.
const maintenanceQueue = new Queue(QUEUE_NAMES.maintenance, {
  connection: redisConnection('worker'),
});

const scheduledOptions = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 60_000 },
  removeOnComplete: { count: 30 },
  removeOnFail: { count: 100 },
};

await maintenanceQueue.upsertJobScheduler(
  'cleanup-tokens',
  { pattern: '0 3 * * *' },
  { name: 'cleanup-tokens', opts: scheduledOptions },
);

await maintenanceQueue.upsertJobScheduler(
  'sweep-orphan-files',
  { pattern: '30 3 * * *' },
  { name: 'sweep-orphan-files', opts: scheduledOptions },
);

await maintenanceQueue.upsertJobScheduler(
  'prune-history',
  { pattern: '0 4 * * *' },
  { name: 'prune-history', opts: scheduledOptions },
);

await maintenanceQueue.upsertJobScheduler(
  'reconcile-ratings',
  { pattern: '0 5 * * *' },
  { name: 'reconcile-ratings', opts: scheduledOptions },
);

await maintenanceQueue.upsertJobScheduler(
  'remind-course-goals',
  { pattern: '0 7 * * *' },
  { name: 'remind-course-goals', opts: scheduledOptions },
);

await maintenanceQueue.upsertJobScheduler(
  'compute-daily-stats',
  { pattern: '15 2 * * *' },
  { name: 'compute-daily-stats', opts: scheduledOptions },
);
await maintenanceQueue.upsertJobScheduler(
  'prune-exports',
  { pattern: '30 4 * * *' },
  { name: 'prune-exports', opts: scheduledOptions },
);

await maintenanceQueue.upsertJobScheduler(
  'award-gamification',
  { pattern: '*/10 * * * *' },
  { name: 'award-gamification', opts: scheduledOptions },
);

await maintenanceQueue.upsertJobScheduler(
  'live-maintenance',
  { pattern: '* * * * *' },
  { name: 'live-maintenance', opts: scheduledOptions },
);

await maintenanceQueue.upsertJobScheduler(
  'prune-recordings',
  { pattern: '45 3 * * *' },
  { name: 'prune-recordings', opts: scheduledOptions },
);

await maintenanceQueue.upsertJobScheduler(
  'prune-audit',
  { pattern: '20 4 * * *' },
  { name: 'prune-audit', opts: scheduledOptions },
);

log.info('Worker started');

const shutdown = async (signal: string) => {
  log.info(`${signal} received, shutting down worker`);
  clearInterval(heartbeat);
  await Promise.all([
    emailWorker.close(),
    maintenanceWorker.close(),
    stopDispatcher(),
    stopEmailDelivery(),
  ]);
  await maintenanceQueue.close();
  await redis.quit();
  await prisma.$disconnect();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
