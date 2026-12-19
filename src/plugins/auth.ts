import fastifyJwt from "@fastify/jwt";
import fp from 'fastify-plugin';
import { env } from "../config/env.js";
import { FastifyRequest } from "fastify";
import { UnauthorizedError } from "../shared/errors/app-error.js";

declare module '@fastify/jwt'{
    interface FastifyJWT {
        payload : { sub : string; sid : string};
        user : { sub : string; sid : string };
    }
}

declare module "fastify" {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest) => Promise<void>;
  }
}

export default fp(
    async (app) => {
        await app.register(fastifyJwt, {
            secret : env.JWT_ACCESS_SECRET,
            sign : { expiresIn : env.ACCESS_TOKEN_TTL_SECONDS },
            verify : { algorithms : ['HS256']},
        });

        app.decorate('authenticate', async (request: FastifyRequest) => {
            try {
                await request.jwtVerify();
            } catch {
                throw new UnauthorizedError('Invalid or expired access token');
            }

            if (
              !request.user.sid ||
              (await app.redis.exists(`revoked:sid:${request.user.sid}`))
            ) {
              throw new UnauthorizedError("Session is no longer valid");
            }
        });
    },
    {name : 'auth', dependencies : ['redis']},
)