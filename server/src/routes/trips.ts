import { createHash } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { noTripEvents, type TripEvents } from '../trips/events.js';
import type { TripService, PointInput } from '../trips/service.js';
import { requireRole, sendError } from './util.js';

const tripSchema = {
  type: 'object',
  required: ['id', 'vanId', 'status', 'startedAt', 'endedAt'],
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    vanId: { type: 'string' },
    status: { type: 'string', enum: ['active', 'completed', 'timed_out'] },
    startedAt: { type: 'string' },
    endedAt: { type: ['string', 'null'] },
  },
} as const;

const positionSchema = {
  type: ['object', 'null'],
  required: ['lat', 'lng', 'accuracyM', 'speedMps', 'headingDeg', 'recordedAt'],
  additionalProperties: false,
  properties: {
    lat: { type: 'number' },
    lng: { type: 'number' },
    accuracyM: { type: ['number', 'null'] },
    speedMps: { type: ['number', 'null'] },
    headingDeg: { type: ['number', 'null'] },
    recordedAt: { type: 'string' },
  },
} as const;

const vanSchema = {
  type: ['object', 'null'],
  required: ['id', 'name'],
  additionalProperties: false,
  properties: { id: { type: 'string' }, name: { type: 'string' } },
} as const;

/** Location uploads are limited per logged-in session (not per IP: many phones share one mobile-network IP). */
const perSession = (request: { headers: { authorization?: string }; ip: string }) =>
  createHash('sha256').update(request.headers.authorization ?? request.ip).digest('hex');

export const MAX_POINTS_PER_REQUEST = 50;

export const tripRoutes = (trips: TripService, events: TripEvents = noTripEvents): FastifyPluginAsync =>
  async (app) => {
    if (typeof app.authenticate !== 'function') throw new Error('authPlugin must be registered before tripRoutes');
    const driverOnly = [app.authenticate, requireRole('driver')];
    const parentOnly = [app.authenticate, requireRole('parent')];

    app.post(
      '/trips/start',
      { preHandler: driverOnly, config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: perSession } }, schema: { response: { 200: tripSchema, 201: tripSchema } } },
      async (request, reply) => {
        const auth = request.auth!;
        const r = await trips.startTrip(auth.schoolId!, auth.userId);
        if (r.kind === 'no_van') return sendError(reply, 409, 'No van is assigned to you. Please contact your school.');
        if (r.kind === 'started') await events.tripStarted(auth.schoolId!, r.trip.vanId, r.trip.id);
        return reply.status(r.kind === 'started' ? 201 : 200).send(r.trip);
      },
    );

    app.post(
      '/trips/end',
      { preHandler: driverOnly, config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: perSession } }, schema: { response: { 200: tripSchema } } },
      async (request, reply) => {
        const auth = request.auth!;
        const r = await trips.endTrip(auth.schoolId!, auth.userId);
        if (r.kind === 'no_active_trip') return sendError(reply, 404, 'You have no active trip.');
        await events.tripEnded(auth.schoolId!, r.trip.vanId, r.trip.id);
        return r.trip;
      },
    );

    app.get(
      '/trips/active',
      {
        preHandler: driverOnly,
        schema: {
          response: {
            200: { type: 'object', required: ['trip'], additionalProperties: false, properties: { trip: { anyOf: [tripSchema, { type: 'null' }] } } },
          },
        },
      },
      async (request) => {
        const auth = request.auth!;
        return { trip: await trips.activeTrip(auth.schoolId!, auth.userId) };
      },
    );

    app.post<{ Body: { points: PointInput[] } }>(
      '/locations',
      {
        preHandler: driverOnly,
        config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: perSession } },
        schema: {
          body: {
            type: 'object',
            required: ['points'],
            additionalProperties: false,
            properties: {
              points: {
                type: 'array',
                minItems: 1,
                maxItems: MAX_POINTS_PER_REQUEST,
                items: {
                  type: 'object',
                  required: ['lat', 'lng', 'recordedAt'],
                  additionalProperties: false,
                  properties: {
                    lat: { type: 'number', minimum: -90, maximum: 90 },
                    lng: { type: 'number', minimum: -180, maximum: 180 },
                    accuracyM: { type: 'number', minimum: 0, maximum: 100000 },
                    speedMps: { type: 'number', minimum: 0, maximum: 200 },
                    headingDeg: { type: 'number', minimum: 0, maximum: 360 },
                    recordedAt: { type: 'string', format: 'date-time', maxLength: 40 },
                  },
                },
              },
            },
          },
          response: {
            200: { type: 'object', required: ['stored', 'ignored'], additionalProperties: false, properties: { stored: { type: 'integer' }, ignored: { type: 'integer' } } },
          },
        },
      },
      async (request, reply) => {
        const auth = request.auth!;
        const r = await trips.storePoints(auth.schoolId!, auth.userId, request.body.points);
        if (r.kind === 'no_active_trip') return sendError(reply, 409, 'Start a trip before sending locations.');
        if (r.latest) await events.position(auth.schoolId!, r.vanId, { ...r.latest, tripId: r.tripId });
        return { stored: r.stored, ignored: r.ignored };
      },
    );

    app.get(
      '/children',
      {
        preHandler: parentOnly,
        schema: {
          response: {
            200: {
              type: 'object',
              required: ['children'],
              additionalProperties: false,
              properties: {
                children: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['id', 'name', 'van', 'tripActive'],
                    additionalProperties: false,
                    properties: { id: { type: 'string' }, name: { type: 'string' }, van: vanSchema, tripActive: { type: 'boolean' } },
                  },
                },
              },
            },
          },
        },
      },
      async (request) => {
        const auth = request.auth!;
        return { children: await trips.myChildren(auth.schoolId!, auth.userId) };
      },
    );

    app.get<{ Params: { childId: string } }>(
      '/children/:childId/location',
      {
        preHandler: parentOnly,
        schema: {
          params: { type: 'object', required: ['childId'], properties: { childId: { type: 'string', format: 'uuid' } } },
          response: {
            200: {
              type: 'object',
              required: ['child', 'van', 'tripActive', 'position'],
              additionalProperties: false,
              properties: {
                child: { type: 'object', required: ['id', 'name'], additionalProperties: false, properties: { id: { type: 'string' }, name: { type: 'string' } } },
                van: vanSchema,
                tripActive: { type: 'boolean' },
                position: positionSchema,
              },
            },
          },
        },
      },
      async (request, reply) => {
        const auth = request.auth!;
        const r = await trips.childLocation(auth.schoolId!, auth.userId, request.params.childId);
        if (r.kind === 'not_found') return sendError(reply, 404, 'Child not found.');
        return { child: r.child, van: r.van, tripActive: r.tripActive, position: r.position };
      },
    );
  };
