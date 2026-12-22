import type { JobContext } from "../context.js";


export async function cleanupTokens(ctx:JobContext) {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const emailTokens = await ctx.prisma.emailToken.deleteMany({
        where : { OR : [{expiresAt : { lt : cutoff}}]},
    });

    const refreshTokens  = await ctx.prisma.refreshToken.deleteMany({
        where : {expiresAt : {lt : cutoff}},
    });
    

    ctx.log.info(
        {emailTokens : emailTokens.count, refreshTokens : refreshTokens.count},
        'Cleaned up expired tokens',
    );
}