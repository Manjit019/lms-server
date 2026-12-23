import { env } from '../../config/env.js';
import { changeEmailMail } from '../../infra/mail/templates.js';
import type { EmailChangeJob } from '../../infra/queue/queues.js';
import type { JobContext } from '../context.js';
import { issueEmailToken } from '../email-tokens.js';

export async function sendEmailChange(ctx: JobContext, data: EmailChangeJob) {
  const user = await ctx.prisma.user.findUnique({ where: { id: data.userId } });
  if (!user || user.status !== 'ACTIVE') return;

  const token = await issueEmailToken(ctx.prisma, user.id, 'CHANGE_EMAIL', {
    newEmail: data.newEmail,
  });

  await ctx.mailer.send(
    changeEmailMail({
      to: data.newEmail,
      name: user.name,
      link: `${env.APP_URL}/confirm-email-change?token=${encodeURIComponent(token)}`,
    }),
  );
}
