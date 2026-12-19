

import fp from 'fastify-plugin';
import { createS3Storage, type StorageService } from '../infra/storage/storage.js';
import { env } from '../config/env.js';

declare module 'fastify' {
    interface FastifyInstance{
        storage : StorageService;
    }
}

export default fp(
    async (app) => {
        app.decorate('storage', createS3Storage({
            endpoint : env.S3_ENDPOINT,
            publicEndpoint : env.S3_PUBLIC_ENDPOINT,
            region : env.S3_REGION,
            bucket : env.S3_BUCKET,
            accessKeyId : env.S3_ACCESS_KEY,
            secretAccessKey : env.S3_SECRET_KEY,
            forcePathStyle : env.S3_FORCE_PATH_STYLE,
        }))
    },
    { name : 'storage'}
);