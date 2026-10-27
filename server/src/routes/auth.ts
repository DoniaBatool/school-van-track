import type { FastifyPluginAsync } from 'fastify';
import { failureReply } from '../auth/plugin.js';
import type { AuthService } from '../auth/service.js';

const accessSchema = {
  type: 'object',
  required: ['state', 'trialEndsAt', 'graceEndsAt'],
  additionalProperties: false,
  properties: {
    state: { type: 'string', enum: ['trial', 'grace', 'active', 'blocked'] },
    reason: { type: 'string', enum: ['inactive', 'suspended', 'expired'] },
    trialEndsAt: { type: 'string' },
    graceEndsAt: { type: 'string' },
  },
} as const;

const userSchema = {
  type: 'object',
  required: ['id', 'name', 'role'],
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    role: { type: 'string', enum: ['parent', 'driver', 'school_admin', 'super_admin'] },
  },
} as const;

const tokenProps = {
  accessToken: { type: 'string' },
  expiresInSeconds: { type: 'integer' },
  refreshToken: { type: 'string' },
} as const;

export const authRoutes = (service: AuthService): FastifyPluginAsync =>
  async (app) => {
    // Fail loudly instead of silently serving /me without authentication.
    if (typeof app.authenticate !== 'function') throw new Error('authPlugin must be registered before authRoutes');
    app.post<{ Body: { phone: string; code: string } }>(
      '/auth/login',
      {
        config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
        schema: {
          body: {
            type: 'object',
            required: ['phone', 'code'],
            additionalProperties: false,
            properties: {
              phone: { type: 'string', minLength: 1, maxLength: 32 },
              code: { type: 'string', minLength: 1, maxLength: 16 },
            },
          },
          response: {
            200: {
              type: 'object',
              required: ['accessToken', 'expiresInSeconds', 'refreshToken', 'user'],
              additionalProperties: false,
              properties: { ...tokenProps, user: userSchema, schoolAccess: accessSchema },
            },
          },
        },
      },
      async (request, reply) => {
        const r = await service.login(request.body.phone, request.body.code);
        if (!r.ok) return failureReply(reply, r);
        const { schoolAccess, ...rest } = r.data;
        return schoolAccess ? { ...rest, schoolAccess } : rest;
      },
    );

    app.post<{ Body: { refreshToken: string } }>(
      '/auth/refresh',
      {
        config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
        schema: {
          body: {
            type: 'object',
            required: ['refreshToken'],
            additionalProperties: false,
            properties: { refreshToken: { type: 'string', minLength: 20, maxLength: 128 } },
          },
          response: {
            200: { type: 'object', required: Object.keys(tokenProps), additionalProperties: false, properties: tokenProps },
          },
        },
      },
      async (request, reply) => {
        const r = await service.refresh(request.body.refreshToken);
        if (!r.ok) return failureReply(reply, r, 'Please log in again.');
        return r.data;
      },
    );

    app.post<{ Body: { refreshToken: string } }>(
      '/auth/logout',
      {
        config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
        schema: {
          body: {
            type: 'object',
            required: ['refreshToken'],
            additionalProperties: false,
            properties: { refreshToken: { type: 'string', minLength: 1, maxLength: 128 } },
          },
        },
      },
      async (request, reply) => {
        await service.logout(request.body.refreshToken);
        return reply.status(204).send();
      },
    );

    app.get(
      '/me',
      {
        preHandler: app.authenticate,
        schema: {
          response: {
            200: {
              type: 'object',
              required: ['user'],
              additionalProperties: false,
              properties: {
                user: {
                  type: 'object',
                  required: ['id', 'name', 'role', 'phone'],
                  additionalProperties: false,
                  properties: { ...userSchema.properties, phone: { type: 'string' } },
                },
                school: {
                  type: 'object',
                  required: ['id', 'name'],
                  additionalProperties: false,
                  properties: { id: { type: 'string' }, name: { type: 'string' } },
                },
                schoolAccess: accessSchema,
              },
            },
          },
        },
      },
      async (request, reply) => {
        const ctx = request.auth!;
        const p = await service.profile(ctx.userId);
        if (!p) return failureReply(reply, { ok: false, kind: 'invalid' }, 'Please log in again.');
        const out: Record<string, unknown> = {
          user: { id: p.user.id, name: p.user.name, role: p.user.role, phone: p.user.phone },
        };
        if (p.school) out.school = { id: p.school.id, name: p.school.name };
        // Only the school office sees plan / trial details. Parents and drivers never do (D-018).
        if (ctx.role === 'school_admin' && ctx.access) out.schoolAccess = ctx.access;
        return out;
      },
    );
  };
