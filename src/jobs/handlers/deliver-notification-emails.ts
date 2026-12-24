import { env } from '../../config/env.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { Mailer } from '../../infra/mail/mailer.js';
import { notificationMail } from '../../infra/mail/templates.js';
import type { JobLogger } from '../context.js';

export type DeliveryDeps = { prisma: PrismaClient; mailer: Mailer; log: JobLogger };

const MAX_ATTEMPTS = 5;

type Claimed = {
  id: string;
  userId: string;
  title: string;
  body: string;
  link: string | null;
  emailTo: string | null;
  attempts: number;
};

export async function deliverPendingEmails(deps: DeliveryDeps, opts: { batchSize?: number } = {}) {
  const { prisma, mailer, log } = deps;
  const batchSize = opts.batchSize ?? 20;

  const claimed = await prisma.$queryRaw<Claimed[]>`
    UPDATE notifications
    SET email_status = 'SENDING',
        email_attempts = email_attempts + 1,
        email_locked_until = now() + interval '2 minutes'
    WHERE id IN (
      SELECT id FROM notifications
      WHERE (email_status = 'PENDING' AND email_available_at <= now())
         OR (email_status = 'SENDING' AND email_locked_until < now())
      ORDER BY id
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, user_id AS "userId", title, body, link,
              email_to AS "emailTo", email_attempts AS "attempts"`;

  for (const n of claimed) {
    try {
      const user = await prisma.user.findUnique({
        where: { id: n.userId },
        select: { email: true, name: true, status: true },
      });
      if (!user || user.status !== 'ACTIVE') {
        await prisma.notification.update({
          where: { id: n.id },
          data: { emailStatus: 'NONE', emailLockedUntil: null },
        });
        continue;
      }

      await mailer.send(
        notificationMail({
          to: n.emailTo ?? user.email,
          name: user.name,
          title: n.title,
          body: n.body,
          link: n.link ? `${env.APP_URL}${n.link}` : undefined,
        }),
      );
      await prisma.notification.update({
        where: { id: n.id },
        data: {
          emailStatus: 'SENT',
          emailSentAt: new Date(),
          emailLockedUntil: null,
          emailLastError: null,
        },
      });
    } catch (err) {
      const dead = n.attempts >= MAX_ATTEMPTS;
      log.warn(
        { err, notificationId: n.id, attempts: n.attempts, dead },
        'Notification email failed',
      );
      await prisma.notification.update({
        where: { id: n.id },
        data: {
          emailStatus: dead ? 'FAILED' : 'PENDING',
          emailLockedUntil: null,
          emailAvailableAt: new Date(Date.now() + n.attempts * n.attempts * 60_000),
          emailLastError: (err instanceof Error ? err.message : String(err)).slice(0, 500),
        },
      });
    }
  }
  return claimed.length;
}
