import { STATUS_CODES } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';

export function sendError(reply: FastifyReply, statusCode: number, message: string): FastifyReply {
  return reply.status(statusCode).send({ statusCode, error: STATUS_CODES[statusCode] ?? 'Error', message });
}

/**
 * preHandler: only the listed roles may continue. Use after app.authenticate.
 * The role comes from the database (AuthContext), never from the request.
 * Returns the reply when it answers, so Fastify does not run the handler.
 */
export function requireRole(...roles: string[]) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
    const auth = request.auth;
    if (!auth || !auth.schoolId || !roles.includes(auth.role)) return sendError(reply, 403, 'You are not allowed to do this.');
    return undefined;
  };
}
