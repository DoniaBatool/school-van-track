import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import type { AuthContext, AuthService } from '../auth/service.js';
import type { StoredPosition, TripEvents } from '../trips/events.js';
import type { TripService } from '../trips/service.js';
import type { PositionStore } from './positions.js';

/**
 * Live tracking over Socket.io (DECISIONS D-025).
 *
 * Security rules (guide section 11):
 *  - A socket must present a valid access token when it connects. Only parents connect (drivers upload over REST).
 *  - A client never names a room. It asks to follow one of ITS OWN children; the server looks up that child's van
 *    and joins the room itself. Anyone else's child, or an unknown id, gets the same "not_found".
 *  - Positions are pushed only while a trip is active; "trip:ended" tells the app to hide the van.
 *  - Every `revalidateMs` the server re-checks the login session (logout, deactivation, expired plan) and each followed
 *    child (moved to another van, deactivated) and cuts access that is no longer allowed.
 */

export interface HubLogger {
  warn(obj: object, msg: string): void;
}

export interface HubDeps {
  auth: AuthService;
  trips: TripService;
  positions: PositionStore;
  log?: HubLogger;
  /** How often sessions and followed children are re-checked. Default 60 seconds. */
  revalidateMs?: number;
}

interface SocketData {
  ctx: AuthContext;
  /** childId -> room */
  follows: Map<string, string>;
  hits: number[];
}

type Ack = (reply: Record<string, unknown>) => void;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_FOLLOWS_PER_SOCKET = 10;
export const MAX_EVENTS_PER_MINUTE = 30;

export const roomFor = (schoolId: string, vanId: string): string => `school:${schoolId}:van:${vanId}`;

export class RealtimeHub implements TripEvents {
  private io: Server | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: HubDeps) {}

  attach(server: HttpServer): void {
    const io = new Server(server, {
      serveClient: false,
      maxHttpBufferSize: 8 * 1024,
      connectTimeout: 10_000,
      // Native apps need no CORS; refuse browser cross-origin pages.
      cors: { origin: false },
    });
    this.io = io;

    io.use(async (socket, next) => {
      try {
        const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
        if (typeof token !== 'string' || token.length === 0 || token.length > 2000) return next(new Error('unauthorized'));
        const r = await this.deps.auth.authenticate(token);
        if (!r.ok) return next(new Error(r.kind === 'blocked' ? 'unavailable' : 'unauthorized'));
        if (r.ctx.role !== 'parent' || !r.ctx.schoolId) return next(new Error('forbidden'));
        (socket.data as SocketData) = { ctx: r.ctx, follows: new Map(), hits: [] };
        return next();
      } catch (err) {
        this.deps.log?.warn({ err }, 'socket auth failed');
        return next(new Error('unauthorized'));
      }
    });

    io.on('connection', (socket) => {
      socket.on('follow', (payload: unknown, ack?: unknown) => void this.follow(socket, payload, ack));
      socket.on('unfollow', (payload: unknown, ack?: unknown) => void this.unfollow(socket, payload, ack));
    });

    const every = this.deps.revalidateMs ?? 60_000;
    this.timer = setInterval(() => void this.revalidateAll(), every);
    this.timer.unref();
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const io = this.io;
    this.io = null;
    if (io) {
      io.disconnectSockets(true);
      await new Promise<void>((resolve) => void io.close(() => resolve()));
    }
  }

  // ---------- messages from the REST routes ----------
  async tripStarted(schoolId: string, vanId: string): Promise<void> {
    await this.safely(async () => {
      await this.deps.positions.clear(vanId);
      this.io?.to(roomFor(schoolId, vanId)).emit('trip:started', { vanId });
    });
  }

  async position(schoolId: string, vanId: string, position: StoredPosition): Promise<void> {
    await this.safely(async () => {
      await this.deps.positions.setIfNewer(vanId, position);
      const { tripId, ...point } = position;
      this.io?.to(roomFor(schoolId, vanId)).emit('position', { vanId, tripId, ...point });
    });
  }

  async tripEnded(schoolId: string, vanId: string): Promise<void> {
    await this.safely(async () => {
      await this.deps.positions.clear(vanId);
      this.io?.to(roomFor(schoolId, vanId)).emit('trip:ended', { vanId });
    });
  }

  private async safely(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      this.deps.log?.warn({ err }, 'live update failed (the database is still correct)');
    }
  }

  // ---------- messages from the app ----------
  private reply(ack: unknown, body: Record<string, unknown>): void {
    if (typeof ack === 'function') (ack as Ack)(body);
  }

  private limited(socket: Socket): boolean {
    const d = socket.data as SocketData;
    const now = Date.now();
    d.hits = d.hits.filter((t) => now - t < 60_000);
    if (d.hits.length >= MAX_EVENTS_PER_MINUTE) return true;
    d.hits.push(now);
    return false;
  }

  private childIdOf(payload: unknown): string | null {
    const id = (payload as { childId?: unknown } | null)?.childId;
    return typeof id === 'string' && UUID.test(id) ? id : null;
  }

  private async follow(socket: Socket, payload: unknown, ack: unknown): Promise<void> {
    try {
      const d = socket.data as SocketData;
      if (this.limited(socket)) return this.reply(ack, { ok: false, error: 'rate_limited' });
      const childId = this.childIdOf(payload);
      if (!childId) return this.reply(ack, { ok: false, error: 'bad_request' });
      if (!d.follows.has(childId) && d.follows.size >= MAX_FOLLOWS_PER_SOCKET) return this.reply(ack, { ok: false, error: 'too_many' });

      const r = await this.deps.trips.childLocation(d.ctx.schoolId!, d.ctx.userId, childId);
      if (r.kind === 'not_found') return this.reply(ack, { ok: false, error: 'not_found' });
      if (!r.van) {
        await this.stopFollowing(socket, childId);
        return this.reply(ack, { ok: true, van: null, tripActive: false, position: null });
      }
      const room = roomFor(d.ctx.schoolId!, r.van.id);
      const old = d.follows.get(childId);
      if (old && old !== room) await this.stopFollowing(socket, childId);
      d.follows.set(childId, room);
      await socket.join(room);

      // Newest known position: Redis first (cheap), the database answer as a fallback.
      let position: unknown = null;
      if (r.tripActive) {
        const cached = await this.deps.positions.get(r.van.id).catch(() => null);
        if (cached) {
          const { tripId: _t, ...point } = cached;
          position = point;
        } else {
          position = r.position;
        }
      }
      return this.reply(ack, { ok: true, van: r.van, tripActive: r.tripActive, position });
    } catch (err) {
      this.deps.log?.warn({ err }, 'follow failed');
      return this.reply(ack, { ok: false, error: 'server_error' });
    }
  }

  private async unfollow(socket: Socket, payload: unknown, ack: unknown): Promise<void> {
    const childId = this.childIdOf(payload);
    if (!childId) return this.reply(ack, { ok: false, error: 'bad_request' });
    await this.stopFollowing(socket, childId);
    return this.reply(ack, { ok: true });
  }

  /** Forget one child; leave the room only if no other followed child uses the same van. */
  private async stopFollowing(socket: Socket, childId: string): Promise<void> {
    const d = socket.data as SocketData;
    const room = d.follows.get(childId);
    if (!room) return;
    d.follows.delete(childId);
    if (![...d.follows.values()].includes(room)) await socket.leave(room);
  }

  // ---------- periodic re-check ----------
  private async revalidateAll(): Promise<void> {
    const io = this.io;
    if (!io) return;
    for (const socket of io.sockets.sockets.values()) {
      try {
        const d = socket.data as SocketData;
        const r = await this.deps.auth.revalidate(d.ctx.sessionId, d.ctx.userId);
        if (!r.ok) {
          socket.disconnect(true);
          continue;
        }
        for (const [childId, room] of [...d.follows]) {
          const c = await this.deps.trips.childLocation(d.ctx.schoolId!, d.ctx.userId, childId);
          const stillRoom = c.kind === 'ok' && c.van ? roomFor(d.ctx.schoolId!, c.van.id) : null;
          if (stillRoom !== room) await this.stopFollowing(socket, childId);
        }
      } catch (err) {
        this.deps.log?.warn({ err }, 'socket revalidation failed');
      }
    }
  }

  /** For tests and monitoring. */
  connectionCount(): number {
    return this.io?.sockets.sockets.size ?? 0;
  }

  /** Runs one re-check now (tests use this instead of waiting). */
  async revalidateNow(): Promise<void> {
    await this.revalidateAll();
  }
}
