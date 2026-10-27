import { STATUS_CODES } from 'node:http';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { authPlugin } from './auth/plugin.js';
import { AuthService } from './auth/service.js';
import type { Env } from './config/env.js';
import type { Db } from './db/client.js';
import { authRoutes } from './routes/auth.js';
import { healthRoutes } from './routes/health.js';
import { tripRoutes } from './routes/trips.js';
import { TripService } from './trips/service.js';

export interface BuildAppOptions {
  env: Env;
  /** Without a database the auth routes are not registered (used by the tiny health-only tests). */
  db?: Db;
  /** Test hook: the clock used for token and trial checks. */
  now?: () => Date;
}

/** Default per-IP limit for every route; login and refresh have stricter limits of their own. */
export const GLOBAL_RATE_LIMIT_PER_MINUTE = 300;

/** Location updates and API payloads are small; reject anything larger early. */
export const BODY_LIMIT_BYTES = 64 * 1024;

/**
 * Creates the Fastify app without starting it, so tests can use app.inject().
 */
export function buildApp({ env, db, now }: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger: env.LOG_LEVEL === 'silent' ? false : { level: env.LOG_LEVEL },
    bodyLimit: BODY_LIMIT_BYTES,
    trustProxy: env.TRUST_PROXY,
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

  app.register(helmet);
  app.register(rateLimit, { global: true, max: GLOBAL_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' });

  app.register(healthRoutes);

  if (db) {
    if (!env.JWT_SECRET || !env.LOGIN_CODE_PEPPER) throw new Error('JWT_SECRET and LOGIN_CODE_PEPPER are required when a database is given');
    const service = new AuthService(db, {
      jwtSecret: env.JWT_SECRET,
      pepper: env.LOGIN_CODE_PEPPER,
      accessTokenMinutes: env.ACCESS_TOKEN_MINUTES,
      refreshTokenDays: env.REFRESH_TOKEN_DAYS,
      now,
    });
    app.register(authPlugin(service));
    app.register(authRoutes(service));
    app.register(tripRoutes(new TripService(db, now)));
  }

  return app;
}
