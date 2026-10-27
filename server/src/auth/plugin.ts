import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthContext, AuthService, Failure } from './service.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
  interface FastifyInstance {
    /** Use as a preHandler on every route that needs a logged-in user. */
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined>;
  }
}

export const BLOCKED_MESSAGE = 'Tracking is currently unavailable. Please contact your school.';

/** Maps an auth failure to the HTTP answer. Parents and drivers never see plan or payment details. */
export function failureReply(reply: FastifyReply, f: Failure, invalidMessage = 'Invalid phone number or code.'): FastifyReply {
  if (f.kind === 'blocked') return reply.status(403).send({ statusCode: 403, error: 'Forbidden', message: BLOCKED_MESSAGE });
  if (f.kind === 'rate_limited') {
    return reply.status(429).send({ statusCode: 429, error: 'Too Many Requests', message: 'Too many attempts. Please wait a few minutes and try again.' });
  }
  return reply.status(401).send({ statusCode: 401, error: 'Unauthorized', message: invalidMessage });
}

/**
 * Registered WITHOUT encapsulation (skip-override, the same flag fastify-plugin sets), so that
 * app.authenticate is visible to the routes registered after it.
 */
export function authPlugin(service: AuthService): FastifyPluginAsync {
  const plugin: FastifyPluginAsync = async (app) => {
    app.decorateRequest('auth', undefined);
    app.decorate('authenticate', async (request: FastifyRequest, reply: FastifyReply) => {
      const header = request.headers.authorization;
      const match = header ? /^Bearer ([A-Za-z0-9._-]+)$/.exec(header) : null;
      // An async hook that answers the request must return the reply, otherwise Fastify still runs the route handler.
      if (!match) return failureReply(reply, { ok: false, kind: 'invalid' }, 'Please log in.');
      const result = await service.authenticate(match[1]!);
      if (!result.ok) return failureReply(reply, result, 'Please log in again.');
      request.auth = result.ctx;
      return undefined;
    });
    };
  (plugin as unknown as Record<symbol, boolean>)[Symbol.for('skip-override')] = true;
  return plugin;
}
