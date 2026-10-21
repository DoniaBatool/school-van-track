import { STATUS_CODES } from 'node:http';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import type { Env } from './config/env.js';
import { healthRoutes } from './routes/health.js';

export interface BuildAppOptions {
  env: Env;
}

/** Location updates and API payloads are small; reject anything larger early. */
export const BODY_LIMIT_BYTES = 64 * 1024;

/**
 * Creates the Fastify app without starting it, so tests can use app.inject().
 */
export function buildApp({ env }: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger: env.LOG_LEVEL === 'silent' ? false : { level: env.LOG_LEVEL },
    bodyLimit: BODY_LIMIT_BYTES,
  });

  // Never leak internal error details (stack traces, SQL, secrets) to clients.
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const statusCode = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
    if (statusCode >= 500) {
      request.log.error({ err: error }, 'request failed');
      return reply.status(500).send({
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'Something went wrong',
      });
    }
    return reply.status(statusCode).send({
      statusCode,
      error: STATUS_CODES[statusCode] ?? 'Error',
      message: error.message,
    });
  });

  app.register(healthRoutes);

  return app;
}
