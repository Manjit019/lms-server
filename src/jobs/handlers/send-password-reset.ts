import { env } from "../../config/env.js";
import { passwordResetMail } from "../../infra/mail/templates.js";
import type { PasswordResetJob } from "../../infra/queue/queues.js";
import type { JobContext } from "../context.js";
import { issueEmailToken } from "../email-tokens.js";


export async function sendPasswordReset(ctx : JobContext, data : PasswordResetJob){
    const user = await ctx.prisma.user.findUnique({where : {email : data.email.toLowerCase()}});

    if(!user || user.status !== 'ACTIVE') return;

    const token = await issueEmailToken(ctx.prisma,user.id , 'PASSWORD_RESET');

    await ctx.mailer.send(
        passwordResetMail({
            to: user.email,
            name : user.name,
            link : `${env.APP_URL}/reset-password?token=${encodeURIComponent(token)}`
        }),
    );
}