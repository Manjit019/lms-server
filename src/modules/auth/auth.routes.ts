import { FastifyRequest } from "fastify";
import { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { createAuthService } from "./auth.service.js";
import { authResponseSchema, loginBodySchema, refreshBodySchema, registerBodySchema, tokensResponseSchema } from "./auth.schema.js";
import { publicUserSchema } from "../users/users.schema.js";
import { randomUUID } from "node:crypto";


const clientMeta = (request : FastifyRequest) => ({
    ip : request.ip,
    userAgent : request.headers['user-agent'],
});

export const authRoutes : FastifyPluginAsyncZod = async (app) => {
    const service = createAuthService(app.prisma,app.redis, (userId,sessionId) => app.jwt.sign({sub : userId , sid : sessionId},{jti : randomUUID()}));

    app.post('/register',{
        config : { rateLimit : { max : 5 , timeWindow : '1 minute'}},
        schema : {
            tags : ['auth'],
            body : registerBodySchema,
            response : {201 : authResponseSchema},
        }
    },
    async (request, reply) => {
        const result = await service.register(request.body, clientMeta(request));
        return reply.status(201).send(result);
    }
    );

    app.post('/login',{
        config : {rateLimit : { max : 10, timeWindow : '1 minute'}},
        schema : {
            tags : ['auth'],
            body : loginBodySchema,
            response : {200 : authResponseSchema},
        }
    },
    async (request ) => service.login(request.body, clientMeta(request)),
    );

    app.post('/refresh',
        {
            config : {rateLimit : {max : 30, timeWindow : '1 minute'}},
            schema : {
                tags : ['auth'],
                body : refreshBodySchema,
                response : {200: tokensResponseSchema},
            }
        },
        async (request) => service.refresh(request.body.refreshToken, clientMeta(request))
    );

    app.post('/logout',
        {
            schema : {
                tags : ['auth'],
                body : refreshBodySchema
            }
        },
        async (request , reply) => {
            await service.logout(request.body.refreshToken);
            return reply.status(204).send();
        }
    );

    app.get('/me',
        {
            onRequest : [app.authenticate],
            schema : {
                tags : ['auth'],
                security : [{bearerAuth : []}],
                response : {200 : publicUserSchema}
            }
        },
        async (request) => service.getProfile(request.user.sub),
    );
}
