import type { JobsOptions } from 'bullmq';
import { type ConnectionOptions, Queue } from 'bullmq';
import { env } from '../../config/env.js';

export const QUEUE_NAMES = {
  email: 'email',
  maintenance: 'maintenance',
  reports: 'reports',
} as const;

export type VerifyEmailJob = { userId: string };
export type PasswordResetJob = { email: string };
export type EmailChangeJob = { userId: string; newEmail: string };
export type GenerateReportJob = { exportId: string; orgId: string };

export function redisConnection(role: 'producer' | 'worker'): ConnectionOptions {
  const url = new URL(env.REDIS_URL);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username || undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0,
    tls: url.protocol === 'rediss:' ? {} : undefined,
    maxRetriesPerRequest: role === 'worker' ? null : 3,
  };
}

const emailJobOptions: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 10_000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

export type Jobs = {
  sendVerifyEmail(userId: string): Promise<void>;
  sendPasswordReset(email: string): Promise<void>;
  sendEmailChange(userId: string, newEmail: string): Promise<void>;
  generateReport(exportId: string, orgId: string): Promise<void>;
  close(): Promise<void>;
};

export function createJobs(): Jobs {
  const emailQueue = new Queue(QUEUE_NAMES.email, {
    connection: redisConnection('producer'),
    defaultJobOptions: emailJobOptions,
  });

  const reportQueue = new Queue(QUEUE_NAMES.reports, {
    connection: redisConnection('producer'),
    defaultJobOptions: {
      attempts: 2,
      backoff: { type: 'exponential', delay: 15_000 },
      removeOnComplete: { age: 3600, count: 500 },
      removeOnFail: { age: 7 * 24 * 3600 },
    },
  });

  return {
    async sendVerifyEmail(userId) {
      await emailQueue.add('verify-email', { userId } satisfies VerifyEmailJob);
    },
    async sendEmailChange(userId, newEmail) {
      await emailQueue.add('email-change', { userId, newEmail } satisfies EmailChangeJob);
    },
    async sendPasswordReset(email) {
      await emailQueue.add('password-reset', { email } satisfies PasswordResetJob);
    },
    async generateReport(exportId, orgId) {
      await reportQueue.add('generate-report', { exportId, orgId } satisfies GenerateReportJob);
    },
    close: async () => {
      await Promise.all([emailQueue.close(), reportQueue.close()]);
    },
  };
}

// Used when JOBS_ENABLED=false (tests): remembers what would have been queued
export type MemoryJobs = Jobs & { calls: { name: string; data: unknown }[] };

export function createMemoryJobs(): MemoryJobs {
  const calls: MemoryJobs['calls'] = [];
  return {
    calls,
    async sendVerifyEmail(userId) {
      calls.push({ name: 'verify-email', data: { userId } });
    },
    async sendEmailChange(userId, newEmail) {
      calls.push({ name: 'email-change', data: { userId, newEmail } });
    },
    async sendPasswordReset(email) {
      calls.push({ name: 'password-reset', data: { email } });
    },
    async generateReport(exportId, orgId) {
      calls.push({ name: 'generate-report', data: { exportId, orgId } });
    },
    async close() {},
  };
}
