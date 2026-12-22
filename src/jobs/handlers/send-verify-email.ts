import { env } from "../../config/env.js";
import { verifyEmailMail } from "../../infra/mail/templates.js";
import { VerifyEmailJob } from "../../infra/queue/queues.js";
import { JobContext } from "../context.js";
import { issueEmailToken } from "../email-tokens.js";


export async function sendVerifyEmail(ctx:JobContext,data : VerifyEmailJob) {
    const user = await ctx.prisma.user.findUnique({where : {id : data.userId}});

    if(!user || user.emailVerifiedAt || user.status !== 'ACTIVE' ) return;

    const token = await issueEmailToken(ctx.prisma,user.id, 'VERIFY_EMAIL');

    await ctx.mailer.send(
        verifyEmailMail({
            to : user.email,
            name : user.name,
            link : `${env.APP_URL}/verify-email?token=${encodeURIComponent(token)}`
        }),
    );
}