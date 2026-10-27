/**
 * Trip + location + parent-view API against a real PostgreSQL. Skipped unless TEST_DATABASE_URL is set.
 * WARNING: wipes the database in TEST_DATABASE_URL (its name must end with "_test").
 */
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/config/env.js';
import { createDb } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import * as s from '../../src/db/schema.js';
import { hashLoginCode } from '../../src/seed/codes.js';
import { buildPlan } from '../../src/seed/plan.js';
import { runSeed, type IssuedCode } from '../../src/seed/run.js';

const url = process.env.TEST_DATABASE_URL;
const PEPPER = 'p'.repeat(48);
const JWT_SECRET = 'j'.repeat(48);
const HEAD = 'parent_name,parent_phone,child_name,van_name,van_plate,driver_name,driver_phone\n';
const CSV_A =
  `${HEAD}Pa One,03001111111,Kid A,Van 1,ABC-1,Dr One,03009999991\n` +
  `Pa One,03001111111,Kid B,Van 1,ABC-1,Dr One,03009999991\n` +
  `Pa Two,03002222222,Kid C,Van 1,ABC-1,Dr One,03009999991\n` +
  `Pa Three,03003333333,Kid D,,,,\n`;
const CSV_B = `${HEAD}Pb One,03101111111,Kid X,Van B,BBB-1,Dr Bee,03109999991\n`;
const DAY = 86_400_000;

describe.skipIf(!url)('trips, locations and parent view (real PostgreSQL)', () => {
  let ctx: ReturnType<typeof createDb>;
  let db: ReturnType<typeof createDb>['db'];
  let app: FastifyInstance;
  let offsetMs = 0;
  const clock = () => new Date(Date.now() + offsetMs);
  let schoolA: string;
  let codes: Record<string, IssuedCode>;

  const makeApp = () =>
    buildApp({ env: loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET, LOGIN_CODE_PEPPER: PEPPER, DATABASE_URL: url }), db, now: clock });

  const token = async (phone: string, a: FastifyInstance = app): Promise<string> => {
    const code = codes[phone]!.code;
    const res = await a.inject({ method: 'POST', url: '/auth/login', payload: { phone, code } });
    expect(res.statusCode).toBe(200);
    return res.json().accessToken;
  };
  const call = (method: 'GET' | 'POST', path: string, tok?: string, payload?: object, a: FastifyInstance = app) =>
    a.inject({ method, url: path, headers: tok ? { authorization: `Bearer ${tok}` } : {}, ...(payload ? { payload } : {}) });
  const iso = (offsetSec = 0) => new Date(clock().getTime() + offsetSec * 1000).toISOString();
  const pt = (offsetSec: number, over: object = {}) => ({ lat: 24.8607, lng: 67.0011, recordedAt: iso(offsetSec), ...over });
  const rows = async (q: string) => (await db.execute(sql.raw(q))) as unknown as Record<string, unknown>[];
  const childId = async (name: string) => (await db.select().from(s.children).where(eq(s.children.name, name)))[0]!.id;

  beforeAll(async () => {
    const name = new URL(url!).pathname.replace(/^\//, '');
    if (!name.endsWith('_test')) throw new Error(`Refusing to wipe "${name}": must end in _test`);
    ctx = createDb(url!, { max: 4 });
    db = ctx.db;
  });
  afterAll(async () => {
    await app?.close();
    await ctx?.close();
  });
  beforeEach(async () => {
    await app?.close();
    offsetMs = 0;
    await db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
    await db.execute(sql`DROP SCHEMA public CASCADE`);
    await db.execute(sql`CREATE SCHEMA public`);
    await runMigrations(url!);
    const common = { superAdmin: { name: 'Donia', phone: '+923180736608' }, pepper: PEPPER, codeTtlDays: 7, reissue: false };
    const a = await runSeed(db, { ...common, school: { name: 'School A', slug: 'school-a', trialEndsAt: new Date(Date.now() + 60 * DAY) }, plan: buildPlan(CSV_A) });
    const b = await runSeed(db, { ...common, school: { name: 'School B', slug: 'school-b', trialEndsAt: new Date(Date.now() + 60 * DAY) }, plan: buildPlan(CSV_B) });
    schoolA = a.schoolId;
    codes = Object.fromEntries([...a.codes, ...b.codes].map((c) => [c.phone, c]));
    // A school admin and a driver without a van, in school A (codes issued directly).
    for (const [phone, name, role, code] of [
      ['+923004444444', 'Office', 'school_admin', 'ADMN-2345'],
      ['+923005555555', 'Spare Driver', 'driver', 'SPAR-2345'],
    ] as const) {
      const [u] = await db.insert(s.users).values({ schoolId: schoolA, phone, name, role }).returning();
      await db.insert(s.loginCodes).values({ schoolId: schoolA, userId: u!.id, codeHash: hashLoginCode(PEPPER, u!.id, code), expiresAt: new Date(Date.now() + 7 * DAY) });
      codes[phone] = { userId: u!.id, name, role: role as 'driver', phone, code, expiresAt: new Date(), whatsappUrl: '' };
    }
    app = makeApp();
  });

  describe('driver: start / active / end', () => {
    it('starts a trip on the driver\'s own van', async () => {
      const t = await token('+923009999991');
      const res = await call('POST', '/trips/start', t);
      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body).toMatchObject({ status: 'active', endedAt: null });
      const van = (await db.select().from(s.vans).where(eq(s.vans.plateNumber, 'ABC-1')))[0]!;
      expect(body.vanId).toBe(van.id);
    });

    it('is idempotent: a second start (retry) returns the same trip, even when sent twice at once', async () => {
      const t = await token('+923009999991');
      const [r1, r2] = await Promise.all([call('POST', '/trips/start', t), call('POST', '/trips/start', t)]);
      expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 201]);
      expect(r1.json().id).toBe(r2.json().id);
      expect((await rows('SELECT count(*)::int AS n FROM trips'))[0]!.n).toBe(1);
      expect((await call('POST', '/trips/start', t)).statusCode).toBe(200);
    });

    it('refuses a driver who has no van', async () => {
      const t = await token('+923005555555');
      const res = await call('POST', '/trips/start', t);
      expect(res.statusCode).toBe(409);
      expect(res.json().message).toMatch(/No van/);
    });

    it('refuses a deactivated van', async () => {
      await db.update(s.vans).set({ isActive: false }).where(eq(s.vans.plateNumber, 'ABC-1'));
      expect((await call('POST', '/trips/start', await token('+923009999991'))).statusCode).toBe(409);
    });

    it('only drivers may use trip and location routes; no token = 401', async () => {
      for (const phone of ['+923001111111', '+923004444444']) {
        const t = await token(phone);
        for (const [m, p, body] of [['POST', '/trips/start'], ['POST', '/trips/end'], ['GET', '/trips/active'], ['POST', '/locations', { points: [pt(0)] }]] as const) {
          expect((await call(m, p, t, body)).statusCode, `${phone} ${p}`).toBe(403);
        }
      }
      for (const [m, p, body] of [['POST', '/trips/start'], ['POST', '/trips/end'], ['GET', '/trips/active'], ['POST', '/locations', { points: [pt(0)] }], ['GET', '/children']] as const) {
        expect((await call(m, p, undefined, body)).statusCode, p).toBe(401);
      }
    });

    it('shows the active trip, then ends it; ending twice is a 404; a new trip can start afterwards', async () => {
      const t = await token('+923009999991');
      expect((await call('GET', '/trips/active', t)).json()).toEqual({ trip: null });
      const started = (await call('POST', '/trips/start', t)).json();
      expect((await call('GET', '/trips/active', t)).json().trip.id).toBe(started.id);
      const ended = await call('POST', '/trips/end', t);
      expect(ended.statusCode).toBe(200);
      expect(ended.json()).toMatchObject({ id: started.id, status: 'completed' });
      expect(ended.json().endedAt).not.toBeNull();
      expect((await call('POST', '/trips/end', t)).statusCode).toBe(404);
      expect((await call('GET', '/trips/active', t)).json()).toEqual({ trip: null });
      const second = await call('POST', '/trips/start', t);
      expect(second.statusCode).toBe(201);
      expect(second.json().id).not.toBe(started.id);
    });

    it('a driver of another school gets their own trip on their own van', async () => {
      const a = (await call('POST', '/trips/start', await token('+923009999991'))).json();
      const b = (await call('POST', '/trips/start', await token('+923109999991'))).json();
      expect(b.id).not.toBe(a.id);
      const vanB = (await db.select().from(s.vans).where(eq(s.vans.plateNumber, 'BBB-1')))[0]!;
      expect(b.vanId).toBe(vanB.id);
    });
  });

  describe('driver: POST /locations', () => {
    it('needs an active trip', async () => {
      const t = await token('+923009999991');
      const res = await call('POST', '/locations', t, { points: [pt(0)] });
      expect(res.statusCode).toBe(409);
      await call('POST', '/trips/start', t);
      await call('POST', '/trips/end', t);
      expect((await call('POST', '/locations', t, { points: [pt(0)] })).statusCode).toBe(409);
    });

    it('stores points, and skips re-sent ones (offline queue) without an error', async () => {
      const t = await token('+923009999991');
      await call('POST', '/trips/start', t);
      const batch = [pt(-3, { accuracyM: 8, speedMps: 5.5, headingDeg: 90 }), pt(-2), pt(-1)];
      expect((await call('POST', '/locations', t, { points: batch })).json()).toEqual({ stored: 3, ignored: 0 });
      expect((await call('POST', '/locations', t, { points: batch })).json()).toEqual({ stored: 0, ignored: 3 });
      expect((await call('POST', '/locations', t, { points: [...batch, pt(0)] })).json()).toEqual({ stored: 1, ignored: 3 });
      const [first] = await rows('SELECT * FROM locations ORDER BY recorded_at LIMIT 1');
      expect(first).toMatchObject({ accuracy_m: 8, speed_mps: 5.5, heading_deg: 90 });
    });

    it('ignores points with a future clock or from long before the trip, keeps the rest', async () => {
      offsetMs = 0;
      const t = await token('+923009999991');
      await call('POST', '/trips/start', t);
      const res = await call('POST', '/locations', t, { points: [pt(600), pt(-3600), pt(-5), pt(30)] });
      expect(res.json()).toEqual({ stored: 2, ignored: 2 }); // +30 s is inside the 2-minute allowance
    });

    it.each([
      ['empty list', { points: [] }],
      ['no points field', {}],
      ['lat too high', { points: [pt(0, { lat: 90.1 })] }],
      ['lng too low', { points: [pt(0, { lng: -180.1 })] }],
      ['negative speed', { points: [pt(0, { speedMps: -1 })] }],
      ['heading over 360', { points: [pt(0, { headingDeg: 361 })] }],
      ['negative accuracy', { points: [pt(0, { accuracyM: -1 })] }],
      ['not a date', { points: [pt(0, { recordedAt: 'yesterday' })] }],
      ['text instead of a number', { points: [pt(0, { lat: 'north' })] }],
      ['missing recordedAt', { points: [{ lat: 1, lng: 1 }] }],
      ['too many points', { points: Array.from({ length: 51 }, (_, i) => pt(-i)) }],
    ])('rejects %s with 400', async (_name, body) => {
      const t = await token('+923009999991');
      await call('POST', '/trips/start', t);
      const res = await call('POST', '/locations', t, body as object);
      expect(res.statusCode).toBe(400);
      expect((await rows('SELECT count(*)::int AS n FROM locations'))[0]!.n).toBe(0);
    });

    it('accepts the largest batch (50)', async () => {
      const t = await token('+923009999991');
      await call('POST', '/trips/start', t);
      const res = await call('POST', '/locations', t, { points: Array.from({ length: 50 }, (_, i) => pt(-i - 1)) });
      expect(res.json()).toEqual({ stored: 50, ignored: 0 });
    });

    it('a trip id or school sent by the client is never used: points always go to the caller\'s own trip', async () => {
      const ta = await token('+923009999991');
      const tb = await token('+923109999991');
      const tripA = (await call('POST', '/trips/start', ta)).json();
      const tripB = (await call('POST', '/trips/start', tb)).json();
      const res = await call('POST', '/locations', tb, { points: [pt(-1)], tripId: tripA.id, schoolId: schoolA } as object);
      expect(res.json()).toEqual({ stored: 1, ignored: 0 });
      expect((await rows(`SELECT count(*)::int AS n FROM locations WHERE trip_id = '${tripA.id}'`))[0]!.n).toBe(0);
      expect((await rows(`SELECT count(*)::int AS n FROM locations WHERE trip_id = '${tripB.id}'`))[0]!.n).toBe(1);
    });

    it('limits uploads per session (60 a minute) without affecting other sessions', async () => {
      const fresh = makeApp();
      const t = await token('+923009999991', fresh);
      const other = await token('+923109999991', fresh);
      await call('POST', '/trips/start', t, undefined, fresh);
      await call('POST', '/trips/start', other, undefined, fresh);
      const codesSeen: number[] = [];
      for (let i = 0; i < 62; i += 1) codesSeen.push((await call('POST', '/locations', t, { points: [pt(-i - 1)] }, fresh)).statusCode);
      expect(codesSeen.slice(0, 60).every((c) => c === 200)).toBe(true);
      expect(codesSeen[61]).toBe(429);
      expect((await call('POST', '/locations', other, { points: [pt(-1)] }, fresh)).statusCode).toBe(200);
      await fresh.close();
    });
  });

  describe('parent view (guide section 11)', () => {
    it('lists only the parent\'s own children, with van and trip state', async () => {
      const t1 = await token('+923001111111');
      const list = (await call('GET', '/children', t1)).json().children;
      expect(list.map((c: { name: string }) => c.name).sort()).toEqual(['Kid A', 'Kid B']);
      expect(list.every((c: { tripActive: boolean; van: { name: string } }) => c.van.name === 'Van 1' && c.tripActive === false)).toBe(true);
      const d = (await call('GET', '/children', await token('+923003333333'))).json().children;
      expect(d).toEqual([{ id: await childId('Kid D'), name: 'Kid D', van: null, tripActive: false }]);
    });

    it('tripActive turns true when the driver starts and false when the trip ends', async () => {
      const driver = await token('+923009999991');
      const parent = await token('+923002222222');
      await call('POST', '/trips/start', driver);
      expect((await call('GET', '/children', parent)).json().children[0].tripActive).toBe(true);
      await call('POST', '/trips/end', driver);
      expect((await call('GET', '/children', parent)).json().children[0].tripActive).toBe(false);
    });

    it('location is visible ONLY during an active trip', async () => {
      const driver = await token('+923009999991');
      const parent = await token('+923001111111');
      const kid = await childId('Kid A');
      const loc = () => call('GET', `/children/${kid}/location`, parent);

      let r = (await loc()).json();
      expect(r).toMatchObject({ tripActive: false, position: null, van: { name: 'Van 1' } });

      await call('POST', '/trips/start', driver);
      r = (await loc()).json();
      expect(r).toMatchObject({ tripActive: true, position: null }); // trip running, no point yet

      await call('POST', '/locations', driver, { points: [pt(-10, { lat: 1 }), pt(-2, { lat: 3 }), pt(-6, { lat: 2 })] });
      r = (await loc()).json();
      expect(r.position).toMatchObject({ lat: 3, lng: 67.0011 }); // newest by device time, even if sent out of order

      await call('POST', '/trips/end', driver);
      r = (await loc()).json();
      expect(r).toMatchObject({ tripActive: false, position: null }); // the history exists but is hidden
      expect((await rows('SELECT count(*)::int AS n FROM locations'))[0]!.n).toBe(3);
    });

    it('a parent cannot see another parent\'s child (same school or another school): plain 404', async () => {
      const driver = await token('+923009999991');
      await call('POST', '/trips/start', driver);
      await call('POST', '/locations', driver, { points: [pt(-1)] });
      const paTwo = await token('+923002222222');
      const own = await call('GET', `/children/${await childId('Kid C')}/location`, paTwo);
      expect(own.statusCode).toBe(200);
      for (const name of ['Kid A', 'Kid X']) {
        const res = await call('GET', `/children/${await childId(name)}/location`, paTwo);
        expect(res.statusCode, name).toBe(404);
        expect(res.json().message).toBe('Child not found.');
      }
      const missing = await call('GET', '/children/00000000-0000-4000-8000-000000000001/location', paTwo);
      expect(missing.json()).toEqual((await call('GET', `/children/${await childId('Kid A')}/location`, paTwo)).json());
      expect((await call('GET', '/children/not-a-uuid/location', paTwo)).statusCode).toBe(400);
    });

    it('a parent in school B sees only school B', async () => {
      const list = (await call('GET', '/children', await token('+923101111111'))).json().children;
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ name: 'Kid X', van: { name: 'Van B' } });
    });

    it('a child without a van, or with a deactivated van, has no van and no location', async () => {
      const parent = await token('+923003333333');
      const r = (await call('GET', `/children/${await childId('Kid D')}/location`, parent)).json();
      expect(r).toEqual({ child: { id: await childId('Kid D'), name: 'Kid D' }, van: null, tripActive: false, position: null });
      const driver = await token('+923009999991');
      await call('POST', '/trips/start', driver);
      await db.update(s.vans).set({ isActive: false }).where(eq(s.vans.plateNumber, 'ABC-1'));
      const pa = await token('+923002222222');
      const r2 = (await call('GET', `/children/${await childId('Kid C')}/location`, pa)).json();
      expect(r2).toMatchObject({ van: null, tripActive: false, position: null });
    });

    it('a deactivated child is hidden', async () => {
      await db.update(s.children).set({ isActive: false }).where(eq(s.children.name, 'Kid C'));
      const pa = await token('+923002222222');
      expect((await call('GET', '/children', pa)).json().children).toEqual([]);
      expect((await call('GET', `/children/${await childId('Kid C')}/location`, pa)).statusCode).toBe(404);
    });

    it('only parents may use the parent routes; the answer holds no driver details', async () => {
      const driver = await token('+923009999991'); // a code works once, so log in once per user
      for (const t of [driver, await token('+923004444444')]) {
        expect((await call('GET', '/children', t)).statusCode).toBe(403);
        expect((await call('GET', `/children/${await childId('Kid A')}/location`, t)).statusCode).toBe(403);
      }
      await call('POST', '/trips/start', driver);
      await call('POST', '/locations', driver, { points: [pt(-1)] });
      const raw = (await call('GET', `/children/${await childId('Kid A')}/location`, await token('+923001111111'))).body;
      expect(raw).not.toMatch(/Dr One|03009999991|\+923009999991|driver/i);
    });

    it('stops working for parents once the school plan is over (D-018)', async () => {
      const parent = await token('+923001111111');
      await db.update(s.schools).set({ trialEndsAt: new Date(Date.now() - 30 * DAY) }).where(eq(s.schools.id, schoolA));
      expect((await call('GET', '/children', parent)).statusCode).toBe(403);
    });
  });
});
