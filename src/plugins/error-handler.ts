
import fp from 'fastify-plugin';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { AppError } from '../shared/errors/app-error.js';
import { FastifyError } from 'fastify';
import { env } from '../config/env.js';


export default fp(async (app) => {
    app.setNotFoundHandler((request,reply)=>{
        reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: `Route ${request.method} ${request.url} not found`,
            requestId: request.id,
          },
        });
    });

    app.setErrorHandler((error:FastifyError,request,reply)=> {
        if (hasZodFastifySchemaValidationErrors(error)) {
          return reply.status(400).send({
            error: {
              code: "VALIDATION_ERROR",
              message: "Request validation failed",
              details: error.validation.map((v) => ({
                path: v.instancePath,
                message: v.message,
              })),
              requestId: request.id,
            },
          });
        };

        if (error instanceof AppError) {
          return reply.status(error.statusCode).send({
            error: {
              code: error.code,
              message: error.message,
              details: error.details,
              requestId: request.id,
            },
          });
        };


        const statusCode = error.statusCode ?? 500;
        if (statusCode < 500) {
          return reply.status(statusCode).send({
            error: {
              code: error.code ?? "BAD_REQUEST",
              message: error.message,
              requestId: request.id,
            },
          });
        };

        request.log.error({ err: error }, "Unhandled error");
        return reply.status(500).send({
          error: {
            code: "INTERNAL_ERROR",
            message:
              env.NODE_ENV === "production"
                ? "Internal server error"
                : error.message,
            requestId: request.id,
          },
        });
    
    });
    
});