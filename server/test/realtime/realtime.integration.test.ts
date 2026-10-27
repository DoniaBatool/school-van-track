/**
 * Live tracking (Socket.io + latest-position store) against a real PostgreSQL. Skipped unless TEST_DATABASE_URL is set.
 * If TEST_REDIS_URL is set, the same flows also run with a real Redis store.
 * WARNING: wipes the database in TEST_DATABASE_URL (its name must end with "_test").
 */
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/config/env.js';
import { createDb } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import * as s from '../../src/db/schema.js';
import { hashLoginCode } from '../../src/seed/codes.js';
import { buildPlan } from '../../src/seed/plan.js';
import { runSeed, type IssuedCode } from '../../src/seed/run.js';
import { MAX_EVENTS_PER_MINUTE } from '../../src/realtime/hub.js';
import { MemoryPositionStore, RedisPositionStore, type PositionStore } from '../../src/realtime/positions.js';

const url = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const PEPPER = 'p'.repeat(48);
const JWT_SECRET = 'j'.repeat(48);
const HEAD = 'parent_name,parent_phone,child_name,van_name,van_plate,driver_name,driver_phone\n';
const CSV_A =
  `${HEAD}Pa One,03001111111,Kid A,Van 1,ABC-1,Dr One,03009999991\n` +
  `Pa Two,03002222222,Kid C,Van 1,ABC-1,Dr One,03009999991\n` +
  `Pa Three,03003333333,Kid D,,,,\n` +
  `Pa Four,03004444441,Kid E,Van 2,ABC-2,Dr Two,03009999992\n`;
const CSV_B = `${HEAD}Pb One,03101111111,Kid X,Van B,BBB-1,Dr Bee,03109999991\n`;
const DAY = 86_400_000;

type Json = Record<string, unknown>;

function suite(label: string, makeStore: () => Promise<PositionStore>) {
  describe.skipIf(!url)(`live tracking, ${label} (real PostgreSQL)`, () => {
    let ctx: ReturnType<typeof createDb>;
    let db: ReturnType<typeof createDb>['db'];
    let app: FastifyInstance;
    let store: PositionStore;
    let base: string;
    let codes: Record<string, IssuedCode>;
    let sockets: Socket[] = [];

    const clock = () => new Date();
    const buildAll = async (positions: PositionStore) => {
      const a = buildApp({
        env: loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET, LOGIN_CODE_PEPPER: PEPPER, DATABASE_URL: url }),
        db,
        now: clock,
        positions,
        revalidateMs: 3_600_000, // tests trigger the re-check themselves
      });
      await a.listen({ port: 0, host: '127.0.0.1' });
      const addr = a.server.address() as { port: number };
      base = `http://127.0.0.1:${addr.port}`;
      return a;
    };

    const login = async (phone: string): Promise<string> => {
      const res = await app.inject({ method: 'POST', url: '/auth/login', payload: { phone, code: codes[phone]!.code } });
      expect(res.statusCode).toBe(200);
      return res.json().accessToken;
    };
    const api = (method: 'GET' | 'POST', path: string, tok: string, payload?: object) =>
      app.inject({ method, url: path, headers: { authorization: `Bearer ${tok}` }, ...(payload ? { payload } : {}) });
    const childId = async (name: string) => (await db.select().from(s.children).where(eq(s.children.name, name)))[0]!.id;
    const iso = (sec = 0) => new Date(Date.now() + sec * 1000).toISOString();
    const pt = (sec: number, over: object = {}) => ({ lat: 24.86, lng: 67.0, recordedAt: iso(sec), ...over });

    /** Connects a socket and waits until it is accepted or refused. */
    const open = (token: unknown): Promise<{ socket: Socket; error?: string }> =>
      new Promise((resolve) => {
        const socket = connect(base, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
        sockets.push(socket);
        received.set(socket, []);
        socket.onAny((event: string) => received.get(socket)!.push(event));
        socket.on('connect', () => resolve({ socket }));
        socket.on('connect_error', (e) => resolve({ socket, error: e.message }));
      });
    const connected = async (phone: string): Promise<Socket> => {
      const { socket, error } = await open(await login(phone));
      expect(error).toBeUndefined();
      return socket;
    };
    const follow = (socket: Socket, payload: unknown): Promise<Json> => socket.timeout(3000).emitWithAck('follow', payload);
    const next = <T = Json>(socket: Socket, event: string, ms = 3000): Promise<T> =>
      new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`no "${event}" within ${ms} ms`)), ms);
        socket.once(event, (data: T) => {
          clearTimeout(t);
          resolve(data);
        });
      });
    // Every event a socket receives is recorded from the moment it connects, so "nothing arrived" cannot be a timing accident.
    const received = new Map<Socket, string[]>();
    const count = (socket: Socket, event: string) => (received.get(socket) ?? []).filter((e) => e === event).length;
    /** Waits a moment, then checks the socket has received exactly `expected` of this event since it connected. */
    const quiet = async (socket: Socket, event: string, expected = 0, ms = 300) => {
      await new Promise((r) => setTimeout(r, ms));
      expect(count(socket, event), `"${event}" received`).toBe(expected);
    };
    const disconnected = (socket: Socket, ms = 3000) =>
      new Promise<void>((resolve, reject) => {
        if (socket.disconnected) return resolve();
        const t = setTimeout(() => reject(new Error('still connected')), ms);
        socket.once('disconnect', () => {
          clearTimeout(t);
          resolve();
        });
      });

    beforeAll(async () => {
      const name = new URL(url!).pathname.replace(/^\//, '');
      if (!name.endsWith('_test')) throw new Error(`Refusing to wipe "${name}": must end in _test`);
      ctx = createDb(url!, { max: 4 });
      db = ctx.db;
    });
    afterAll(async () => {
      await ctx?.close();
    });
    beforeEach(async () => {
      await db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
      await db.execute(sql`DROP SCHEMA public CASCADE`);
      await db.execute(sql`CREATE SCHEMA public`);
      await runMigrations(url!);
      const common = { superAdmin: { name: 'Donia', phone: '+923180736608' }, pepper: PEPPER, codeTtlDays: 7, reissue: false };
      const a = await runSeed(db, { ...common, school: { name: 'School A', slug: 'school-a', trialEndsAt: new Date(Date.now() + 60 * DAY) }, plan: buildPlan(CSV_A) });
      const b = await runSeed(db, { ...common, school: { name: 'School B', slug: 'school-b', trialEndsAt: new Date(Date.now() + 60 * DAY) }, plan: buildPlan(CSV_B) });
      codes = Object.fromEntries([...a.codes, ...b.codes].map((c) => [c.phone, c]));
      const [u] = await db.insert(s.users).values({ schoolId: a.schoolId, phone: '+923007777777', name: 'Office', role: 'school_admin' }).returning();
      await db.insert(s.loginCodes).values({ schoolId: a.schoolId, userId: u!.id, codeHash: hashLoginCode(PEPPER, u!.id, 'ADMN-2345'), expiresAt: new Date(Date.now() + 7 * DAY) });
      codes['+923007777777'] = { userId: u!.id, name: 'Office', role: 'driver', phone: '+923007777777', code: 'ADMN-2345', expiresAt: new Date(), whatsappUrl: '' };
      store = await makeStore();
      app = await buildAll(store);
    });
    afterEach(async () => {
      for (const sk of sockets) sk.close();
      sockets = [];
      await app?.close();
      await store?.close();
    });

    describe('connecting', () => {
      it('refuses a missing, empty, wrong or non-string token with the same generic error', async () => {
        for (const bad of [undefined, '', 'garbage', 12345, 'x'.repeat(3000)]) {
          const r = await open(bad);
          expect(r.error, String(bad)).toBe('unauthorized');
        }
      });
      it('refuses drivers and school admins (only parents follow vans)', async () => {
        expect((await open(await login('+923009999991'))).error).toBe('forbidden');
        expect((await open(await login('+923007777777'))).error).toBe('forbidden');
      });
      it('refuses a parent whose school plan is over, without payment words', async () => {
        const tok = await login('+923001111111');
        await db.update(s.schools).set({ trialEndsAt: new Date(Date.now() - 30 * DAY) }).where(eq(s.schools.slug, 'school-a'));
        expect((await open(tok)).error).toBe('unavailable');
      });
      it('accepts a valid parent', async () => {
        const { error } = await open(await login('+923001111111'));
        expect(error).toBeUndefined();
      });
    });

    describe('following a child', () => {
      it('follows the parent\'s own child and reports no trip yet', async () => {
        const sk = await connected('+923001111111');
        expect(await follow(sk, { childId: await childId('Kid A') })).toEqual({ ok: true, van: { id: expect.any(String), name: 'Van 1' }, tripActive: false, position: null });
      });
      it('answers "not_found" for another parent\'s child (same or other school) and for an unknown id', async () => {
        const sk = await connected('+923001111111');
        for (const id of [await childId('Kid C'), await childId('Kid X'), randomUUID()]) {
          expect(await follow(sk, { childId: id })).toEqual({ ok: false, error: 'not_found' });
        }
      });
      it('rejects a malformed request, including a client trying to name a room', async () => {
        const sk = await connected('+923001111111');
        for (const bad of [undefined, null, {}, { childId: 'nope' }, { childId: 5 }, { room: 'school:x:van:y' }, 'text']) {
          expect(await follow(sk, bad)).toEqual({ ok: false, error: 'bad_request' });
        }
      });
      it('a child with no van follows nothing', async () => {
        const sk = await connected('+923003333333');
        expect(await follow(sk, { childId: await childId('Kid D') })).toEqual({ ok: true, van: null, tripActive: false, position: null });
      });
      it('limits how many requests one socket may send per minute', async () => {
        const sk = await connected('+923001111111');
        const id = await childId('Kid A');
        const results: unknown[] = [];
        for (let i = 0; i < MAX_EVENTS_PER_MINUTE + 2; i += 1) results.push(((await follow(sk, { childId: id })) as { error?: string }).error);
        expect(results.slice(0, MAX_EVENTS_PER_MINUTE).every((e) => e === undefined)).toBe(true);
        expect(results.at(-1)).toBe('rate_limited');
      });
    });

    describe('live events', () => {
      it('pushes trip start, positions and trip end to followers of that van only', async () => {
        const driver = await login('+923009999991');
        const one = await connected('+923001111111'); // follows Kid A  (Van 1)
        const two = await connected('+923002222222'); // follows Kid C  (Van 1)
        const idle = await connected('+923003333333'); // follows nothing useful (Kid D, no van)
        const other = await connected('+923101111111'); // school B, Van B
        const four = await connected('+923004444441'); // Van 2, same school, different van
        await follow(one, { childId: await childId('Kid A') });
        await follow(two, { childId: await childId('Kid C') });
        await follow(idle, { childId: await childId('Kid D') });
        await follow(other, { childId: await childId('Kid X') });
        await follow(four, { childId: await childId('Kid E') });

        const started1 = next(one, 'trip:started');
        const started2 = next(two, 'trip:started');
        expect((await api('POST', '/trips/start', driver)).statusCode).toBe(201);
        const van = (await db.select().from(s.vans).where(eq(s.vans.plateNumber, 'ABC-1')))[0]!;
        expect(await started1).toEqual({ vanId: van.id });
        expect(await started2).toEqual({ vanId: van.id });

        const got1 = next(one, 'position');
        const got2 = next(two, 'position');
        const res = await api('POST', '/locations', driver, { points: [pt(-4, { lat: 1 }), pt(-1, { lat: 2, speedMps: 6, headingDeg: 45 }), pt(-3, { lat: 3 })] });
        expect(res.json()).toEqual({ stored: 3, ignored: 0 });
        const p = (await got1) as Json;
        expect(await got2).toEqual(p);
        expect(p).toMatchObject({ vanId: van.id, lat: 2, speedMps: 6, headingDeg: 45 }); // only the newest point is pushed
        expect(Object.keys(p).sort()).toEqual(['accuracyM', 'headingDeg', 'lat', 'lng', 'recordedAt', 'speedMps', 'tripId', 'vanId']);
        expect(JSON.stringify(p)).not.toMatch(/Dr One|0300999|driver/i);

        for (const sk of [idle, other, four]) {
          await quiet(sk, 'position');
          await quiet(sk, 'trip:started', 0, 50);
        }
        expect(count(one, 'position')).toBe(1); // exactly one push: the newest point of the batch

        const ended1 = next(one, 'trip:ended');
        expect((await api('POST', '/trips/end', driver)).statusCode).toBe(200);
        expect(await ended1).toEqual({ vanId: van.id });
        // after the trip nothing more is pushed (and uploads are refused anyway)
        expect((await api('POST', '/locations', driver, { points: [pt(0)] })).statusCode).toBe(409);
        await quiet(one, 'position', 1);
      });

      it('a parent who does not follow gets nothing, and one who unfollows stops getting updates', async () => {
        const driver = await login('+923009999991');
        const never = await connected('+923001111111');
        const quitter = await connected('+923002222222');
        const kid = await childId('Kid C');
        await follow(quitter, { childId: kid });
        expect(await quitter.timeout(3000).emitWithAck('unfollow', { childId: kid })).toEqual({ ok: true });
        await api('POST', '/trips/start', driver);
        await api('POST', '/locations', driver, { points: [pt(-1)] });
        await quiet(never, 'position');
        await quiet(quitter, 'position');
        await quiet(quitter, 'trip:started', 0, 50);
      });

      it('a parent who opens the app mid-trip gets the newest position at once; after the trip it is hidden', async () => {
        const driver = await login('+923009999991');
        await api('POST', '/trips/start', driver);
        await api('POST', '/locations', driver, { points: [pt(-5, { lat: 5 }), pt(-2, { lat: 8 })] });
        const sk = await connected('+923001111111');
        const r = (await follow(sk, { childId: await childId('Kid A') })) as { tripActive: boolean; position: Json };
        expect(r.tripActive).toBe(true);
        expect(r.position).toMatchObject({ lat: 8 });
        expect(Object.keys(r.position)).not.toContain('tripId');
        await api('POST', '/trips/end', driver);
        expect(await store.get((await db.select().from(s.vans).where(eq(s.vans.plateNumber, 'ABC-1')))[0]!.id)).toBeNull();
        const later = await connected('+923002222222');
        expect(await follow(later, { childId: await childId('Kid C') })).toMatchObject({ ok: true, tripActive: false, position: null });
      });

      it('the next trip does not show the previous trip\'s last position', async () => {
        const driver = await login('+923009999991');
        await api('POST', '/trips/start', driver);
        await api('POST', '/locations', driver, { points: [pt(-1, { lat: 77 })] });
        await api('POST', '/trips/end', driver);
        await api('POST', '/trips/start', driver);
        const sk = await connected('+923001111111');
        expect(await follow(sk, { childId: await childId('Kid A') })).toMatchObject({ tripActive: true, position: null });
      });

      it('an upload still succeeds if the live layer fails (the database is the truth)', async () => {
        const broken: PositionStore = {
          setIfNewer: async () => {
            throw new Error('redis down');
          },
          get: async () => {
            throw new Error('redis down');
          },
          clear: async () => {
            throw new Error('redis down');
          },
          close: async () => {},
        };
        const a2 = buildApp({
          env: loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET, LOGIN_CODE_PEPPER: PEPPER, DATABASE_URL: url }),
          db,
          positions: broken,
        });
        const login2 = (await a2.inject({ method: 'POST', url: '/auth/login', payload: { phone: '03009999991', code: codes['+923009999991']!.code } })).json().accessToken;
        const h = { authorization: `Bearer ${login2}` };
        expect((await a2.inject({ method: 'POST', url: '/trips/start', headers: h })).statusCode).toBe(201);
        const r = await a2.inject({ method: 'POST', url: '/locations', headers: h, payload: { points: [pt(-1)] } });
        expect(r.statusCode).toBe(200);
        expect(r.json()).toEqual({ stored: 1, ignored: 0 });
        expect((await a2.inject({ method: 'POST', url: '/trips/end', headers: h })).statusCode).toBe(200);
        await a2.close();
      });
    });

    describe('access is re-checked while connected', () => {
      it('logout cuts the socket at the next check', async () => {
        const phone = '+923001111111';
        const login1 = await app.inject({ method: 'POST', url: '/auth/login', payload: { phone, code: codes[phone]!.code } });
        const { accessToken, refreshToken } = login1.json();
        const { socket } = await open(accessToken);
        await follow(socket, { childId: await childId('Kid A') });
        await app.inject({ method: 'POST', url: '/auth/logout', payload: { refreshToken } });
        await app.realtime.revalidateNow();
        await disconnected(socket);
      });
      it('a deactivated user, or a school whose plan ended, is cut off', async () => {
        const a = await connected('+923001111111');
        const b = await connected('+923002222222');
        await db.update(s.users).set({ isActive: false }).where(eq(s.users.phone, '+923001111111'));
        await app.realtime.revalidateNow();
        await disconnected(a);
        expect(b.connected).toBe(true);
        await db.update(s.schools).set({ planStatus: 'suspended' }).where(eq(s.schools.slug, 'school-a'));
        await app.realtime.revalidateNow();
        await disconnected(b);
      });
      it('a child moved to another van, or deactivated, stops receiving the old van\'s positions', async () => {
        const driver = await login('+923009999991');
        const sk = await connected('+923001111111');
        const sk2 = await connected('+923002222222');
        await follow(sk, { childId: await childId('Kid A') });
        await follow(sk2, { childId: await childId('Kid C') });
        await api('POST', '/trips/start', driver);
        const van2 = (await db.select().from(s.vans).where(eq(s.vans.plateNumber, 'ABC-2')))[0]!;
        await db.update(s.children).set({ vanId: van2.id }).where(eq(s.children.name, 'Kid A'));
        await db.update(s.children).set({ isActive: false }).where(eq(s.children.name, 'Kid C'));
        await app.realtime.revalidateNow();
        await api('POST', '/locations', driver, { points: [pt(-1)] });
        await quiet(sk, 'position');
        await quiet(sk2, 'position');
      });
      it('a socket that is still allowed keeps working after a re-check', async () => {
        const driver = await login('+923009999991');
        const sk = await connected('+923001111111');
        await follow(sk, { childId: await childId('Kid A') });
        await app.realtime.revalidateNow();
        await api('POST', '/trips/start', driver);
        const got = next(sk, 'position');
        await api('POST', '/locations', driver, { points: [pt(-1)] });
        expect(await got).toMatchObject({ lat: 24.86 });
      });
    });
  });
}

suite('memory store', async () => new MemoryPositionStore());
describe.skipIf(!redisUrl)('redis wiring', () => {
  suite('real Redis store', () => RedisPositionStore.connect(redisUrl!, `vt-test-${randomUUID()}:`));
});
