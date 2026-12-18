import cors from "@fastify/cors";
import helmet from '@fastify/helmet';
import fp from 'fastify-plugin';
import { env } from "../config/env.js";

export default fp(async (app) => {
    await app.register(helmet);
    await app.register(cors,{
        origin : env.CORS_ORIGINS,
        credentials : true
    })
})