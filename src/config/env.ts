import 'dotenv/config';
import {z} from "zod";

const schema = z.object({
    NODE_ENV : z.enum(['development','test','production']).default('development'),
    PORT : z.coerce.number().default(3000),
    HOST : z.string().default('0.0.0.0'),
    LOG_LEVEL : z.enum(['fatal','error','warn','info','debug','trace','silent']).default('info'),

    CORS_ORIGINS : z.string().default('http://localhost:3001').transform((s)=> s.split(',').map((o)=> o.trim())),

    DATABASE_URL : z.string().url(),
    REDIS_URL : z.string().url(),
});

export const env = schema.parse(process.env);