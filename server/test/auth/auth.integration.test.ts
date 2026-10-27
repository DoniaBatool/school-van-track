/**
 * Login / session API against a real PostgreSQL. Skipped unless TEST_DATABASE_URL is set.
 * WARNING: wipes the database in TEST_DATABASE_URL (its name must end with "_test").
 */
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MAX_CODE_ATTEMPTS } from '../../src/auth/service.js';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/config/env.js';
import { createDb } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import * as s from '../../src/db/schema.js';
import { withSchool } from '../../src/db/scoped.js';
import { hashLoginCode } from '../../src/seed/codes.js';
import { buildPlan } from '../../src/seed/plan.js';
import { runSeed, type IssuedCode } from '../../src/seed/run.js';

const url = process.env.TEST_DATABASE_URL;
const PEPPER = 'p'.repeat(48);
const JWT_SECRET = 'j'.repeat(48);
const HEAD = 'parent_name,parent_phone,child_name,van_name,van_plate,driver_name,driver_phone\n';
const CSV = `${HEAD}Pa One,03001111111,Kid A,Van 1,ABC-1,Dr One,03009999991\nPa Two,03002222222,Kid B,Van 1,ABC-1,Dr One,03009999991\n`;
const DAY = 86_400_000;
const INVALID_BODY = { statusCode: 401, error: 'Unauthorized', message: 'Invalid phone number or code.' };

describe.skipIf(!url)('auth API (real PostgreSQL)', () => {
  let ctx: ReturnType<typeof createDb>;
  let db: ReturnType<typeof createDb>['db'];
  let app: FastifyInstance;
  let offsetMs = 0; // moves the API clock forward
  const clock = () => new Date(Date.now() + offsetMs);
  let schoolId: string;
  let codes: Record<string, IssuedCode>; // by phone
  let adminId: string;
  let adminCode: string;

  const makeApp = () =>
    buildApp({
      env: loadEnv({ NODE_ENV: 'test', LOG_LEVEL: (process.env.TEST_LOG as 'error' | undefined) ?? 'silent', JWT_SECRET, LOGIN_CODE_PEPPER: PEPPER, DATABASE_URL: url }),
      db,
      now: clock,
    });

  const login = (phone: string, code: string, a: FastifyInstance = app) =>
    a.inject({ method: 'POST', url: '/auth/login', payload: { phone, code } });
  const me = (token?: string) =>
    app.inject({ method: 'GET', url: '/me', headers: token ? { authorization: `Bearer ${token}` } : {} });
  const row = async (table: string, where: string) =>
    (await db.execute(sql.raw(`SELECT * FROM ${table} WHERE ${where}`)))[0] as Record<string, unknown> | undefined;

  async function seedAll() {
    await db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
    await db.execute(sql`DROP SCHEMA public CASCADE`);
    await db.execute(sql`CREATE SCHEMA public`);
    await runMigrations(url!);
    const r = await runSeed(db, {
      school: { name: 'Auth Test School', slug: 'auth-test', trialEndsAt: new Date(Date.now() + 60 * DAY) },
      superAdmin: { name: 'Donia', phone: '+923180736608' },
      plan: buildPlan(CSV),
      pepper: PEPPER,
      codeTtlDays: 7,
      reissue: false,
    });
    schoolId = r.schoolId;
    codes = Object.fromEntries(r.codes.map((c) => [c.phone, c]));
    // A school admin (the seed script does not create admins yet), with a code issued directly.
    const [admin] = await db.insert(s.users).values({ schoolId, phone: '+923004444444', name: 'Office', role: 'school_admin' }).returning();
    adminId = admin!.id;
    adminCode = 'ADMN-2345';
    await db.insert(s.loginCodes).values({
      schoolId,
      userId: adminId,
      codeHash: hashLoginCode(PEPPER, adminId, adminCode),
      expiresAt: new Date(Date.now() + 7 * DAY),
    });
  }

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
    await seedAll();
    app = makeApp();
  });

  describe('POST /auth/login', () => {
    it('logs a parent in and uses the code up', async () => {
      const c = codes['+923001111111']!;
      const res = await login('03001111111', c.code);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.user).toMatchObject({ name: 'Pa One', role: 'parent' });
      expect(body.accessToken.split('.')).toHaveLength(3);
      expect(body.refreshToken.length).toBeGreaterThanOrEqual(43);
      expect(body.expiresInSeconds).toBe(15 * 60);
      expect(body.schoolAccess).toBeUndefined(); // parents never see plan details
      expect((await row('login_codes', `user_id = '${c.userId}'`))!.used_at).not.toBeNull();
      expect((await login('03001111111', c.code)).json()).toEqual(INVALID_BODY); // single use
    });

    it('accepts +92 / 92 phone formats and a lower-case code with spaces', async () => {
      const c = codes['+923002222222']!;
      const typed = c.code.toLowerCase().replace('-', ' ');
      expect((await login('+92 300 2222222', typed)).statusCode).toBe(200);
    });

    it('stores only hashes: no plain refresh token or code in the database', async () => {
      const c = codes['+923001111111']!;
      const body = (await login('03001111111', c.code)).json();
      const dump = JSON.stringify([
        await db.select().from(s.authSessions),
        await db.select().from(s.loginCodes),
      ]);
      expect(dump).not.toContain(body.refreshToken);
      expect(dump).not.toContain(body.accessToken);
      expect(dump).not.toContain(c.code);
    });

    it('answers identically for a wrong code, an unknown number and a badly formed code', async () => {
      const wrong = await login('03001111111', 'AAAA-AAAA');
      const unknown = await login('03005555555', 'AAAA-AAAA');
      const garbage = await login('03001111111', 'hello');
      const badPhone = await login('12345', 'AAAA-AAAA');
      for (const r of [wrong, unknown, garbage, badPhone]) {
        expect(r.statusCode).toBe(401);
        expect(r.json()).toEqual(INVALID_BODY);
      }
    });

    it('counts wrong guesses and revokes the code after the limit; the admin must issue a new one', async () => {
      const c = codes['+923001111111']!;
      for (let i = 0; i < MAX_CODE_ATTEMPTS; i += 1) {
        expect((await login('03001111111', 'AAAA-AAAA')).statusCode).toBe(401);
      }
      const r = await row('login_codes', `user_id = '${c.userId}'`);
      expect(r!.failed_attempts).toBe(MAX_CODE_ATTEMPTS);
      expect(r!.revoked_at).not.toBeNull();
      expect((await login('03001111111', c.code)).statusCode).toBe(401); // even the right code is now dead
    });

    it('a few typos do not lock the code', async () => {
      const c = codes['+923001111111']!;
      for (let i = 0; i < 3; i += 1) await login('03001111111', 'AAAA-AAAA');
      expect((await login('03001111111', c.code)).statusCode).toBe(200);
    });

    it('rejects an expired code', async () => {
      const c = codes['+923001111111']!;
      offsetMs = 8 * DAY;
      expect((await login('03001111111', c.code)).json()).toEqual(INVALID_BODY);
    });

    it('rejects a revoked code and a deactivated user', async () => {
      const c = codes['+923001111111']!;
      await db.update(s.loginCodes).set({ revokedAt: new Date() }).where(eq(s.loginCodes.userId, c.userId));
      expect((await login('03001111111', c.code)).statusCode).toBe(401);
      const d = codes['+923002222222']!;
      await db.update(s.users).set({ isActive: false }).where(eq(s.users.id, d.userId));
      expect((await login('03002222222', d.code)).statusCode).toBe(401);
    });

    it('a code only works for the user it was issued to', async () => {
      const c = codes['+923001111111']!;
      expect((await login('03002222222', c.code)).statusCode).toBe(401);
    });

    it('the super admin has no login code and cannot sign in with the app login', async () => {
      expect((await login('03180736608', 'AAAA-AAAA')).statusCode).toBe(401);
    });

    it('validates the body', async () => {
      const post = (payload: unknown) => app.inject({ method: 'POST', url: '/auth/login', payload: payload as object });
      expect((await post({})).statusCode).toBe(400);
      expect((await post({ phone: '03001111111' })).statusCode).toBe(400);
      expect((await post({ phone: {}, code: 'AAAA-AAAA' })).statusCode).toBe(400);
      // Unknown extra fields are dropped by the validator (never used), so a client cannot smuggle in a role.
      expect((await post({ phone: '03001111111', code: 'AAAA-AAAA', role: 'super_admin' })).statusCode).toBe(401);
      expect((await post({ phone: 'x'.repeat(33), code: 'AAAA-AAAA' })).statusCode).toBe(400);
      const big = await app.inject({ method: 'POST', url: '/auth/login', payload: { phone: 'x'.repeat(70_000), code: 'A' } });
      expect(big.statusCode).toBe(413);
    });

    it('never leaks details on a malformed request or in the error', async () => {
      const res = await app.inject({ method: 'POST', url: '/auth/login', headers: { 'content-type': 'application/json' }, payload: '{bad' });
      expect(res.statusCode).toBe(400);
      expect(JSON.stringify(res.json())).not.toMatch(/stack|postgres|SELECT/i);
    });

    it('sends security headers', async () => {
      const res = await app.inject({ method: 'GET', url: '/health' });
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-powered-by']).toBeUndefined();
    });
  });

  describe('plan / trial / grace (D-018, D-019)', () => {
    const setSchool = (over: Partial<typeof s.schools.$inferInsert>) =>
      db.update(s.schools).set(over).where(eq(s.schools.id, schoolId));

    it('during grace everything works; only the school admin sees the warning', async () => {
      await setSchool({ trialEndsAt: new Date(Date.now() - 2 * DAY) }); // grace_days = 7
      const p = await login('03001111111', codes['+923001111111']!.code);
      expect(p.statusCode).toBe(200);
      expect(p.json().schoolAccess).toBeUndefined();
      const a = await login('03004444444', adminCode);
      expect(a.statusCode).toBe(200);
      expect(a.json().schoolAccess).toMatchObject({ state: 'grace' });
    });

    it('after the grace period parents and drivers get a plain 403 and the code is NOT used up', async () => {
      await setSchool({ trialEndsAt: new Date(Date.now() - 30 * DAY) });
      const c = codes['+923001111111']!;
      const r = await login('03001111111', c.code);
      expect(r.statusCode).toBe(403);
      expect(r.json().message).toBe('Tracking is currently unavailable. Please contact your school.');
      expect(JSON.stringify(r.json())).not.toMatch(/trial|pay|plan|subscription|expired/i);
      expect((await login('03009999991', codes['+923009999991']!.code)).statusCode).toBe(403);
      expect((await row('login_codes', `user_id = '${c.userId}'`))!.used_at).toBeNull();
      await setSchool({ planStatus: 'active' }); // school pays
      expect((await login('03001111111', c.code)).statusCode).toBe(200); // same code still works
    });

    it('a wrong code on a blocked school is still just "invalid" (does not reveal the school state)', async () => {
      await setSchool({ trialEndsAt: new Date(Date.now() - 30 * DAY) });
      expect((await login('03001111111', 'AAAA-AAAA')).json()).toEqual(INVALID_BODY);
    });

    it('the school admin can still sign in after expiry and sees why', async () => {
      await setSchool({ trialEndsAt: new Date(Date.now() - 30 * DAY) });
      const a = await login('03004444444', adminCode);
      expect(a.statusCode).toBe(200);
      expect(a.json().schoolAccess).toMatchObject({ state: 'blocked', reason: 'expired' });
    });

    it('a deactivated school blocks everyone, including its admin', async () => {
      await setSchool({ isActive: false });
      expect((await login('03004444444', adminCode)).statusCode).toBe(403);
    });
  });

  describe('GET /me and access tokens', () => {
    async function parentToken() {
      const body = (await login('03001111111', codes['+923001111111']!.code)).json();
      return body as { accessToken: string; refreshToken: string };
    }

    it('needs a valid bearer token', async () => {
      expect((await me()).statusCode).toBe(401);
      expect((await me('garbage')).statusCode).toBe(401);
      expect((await app.inject({ method: 'GET', url: '/me', headers: { authorization: 'Basic abc' } })).statusCode).toBe(401);
    });

    it('returns the profile; parents see no plan details, the admin does', async () => {
      const t = await parentToken();
      const r = await me(t.accessToken);
      expect(r.statusCode).toBe(200);
      expect(r.json()).toEqual({
        user: { id: codes['+923001111111']!.userId, name: 'Pa One', role: 'parent', phone: '+923001111111' },
        school: { id: schoolId, name: 'Auth Test School' },
      });
      const a = (await login('03004444444', adminCode)).json();
      expect((await me(a.accessToken)).json().schoolAccess).toMatchObject({ state: 'trial' });
    });

    it('an access token expires', async () => {
      const t = await parentToken();
      offsetMs = 16 * 60_000;
      expect((await me(t.accessToken)).statusCode).toBe(401);
    });

    it('a token signed with another secret is refused', async () => {
      const t = await parentToken();
      const other = buildApp({
        env: loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: 'z'.repeat(48), LOGIN_CODE_PEPPER: PEPPER }),
        db,
        now: clock,
      });
      const res = await other.inject({ method: 'GET', url: '/me', headers: { authorization: `Bearer ${t.accessToken}` } });
      expect(res.statusCode).toBe(401);
      await other.close();
    });

    it('stops working at once when the user is deactivated', async () => {
      const t = await parentToken();
      await db.update(s.users).set({ isActive: false }).where(eq(s.users.id, codes['+923001111111']!.userId));
      expect((await me(t.accessToken)).statusCode).toBe(401);
    });

    it('stops working for parents (not the admin) when the school is blocked', async () => {
      const t = await parentToken();
      const a = (await login('03004444444', adminCode)).json();
      await db.update(s.schools).set({ trialEndsAt: new Date(Date.now() - 30 * DAY) }).where(eq(s.schools.id, schoolId));
      expect((await me(t.accessToken)).statusCode).toBe(403);
      expect((await me(a.accessToken)).statusCode).toBe(200);
    });
  });

  describe('refresh and logout', () => {
    it('refresh gives a new working access token and keeps the same refresh token', async () => {
      const first = (await login('03001111111', codes['+923001111111']!.code)).json();
      offsetMs = 20 * 60_000; // access token has expired
      expect((await me(first.accessToken)).statusCode).toBe(401);
      const r = await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: first.refreshToken } });
      expect(r.statusCode).toBe(200);
      expect(r.json().refreshToken).toBe(first.refreshToken);
      expect((await me(r.json().accessToken)).statusCode).toBe(200);
    });

    it('refresh extends the life of the session; an unused session eventually dies', async () => {
      await db.update(s.schools).set({ planStatus: 'active' }).where(eq(s.schools.id, schoolId)); // so the plan date does not interfere
      const first = (await login('03001111111', codes['+923001111111']!.code)).json();
      offsetMs = 50 * DAY;
      expect((await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: first.refreshToken } })).statusCode).toBe(200);
      offsetMs = 100 * DAY; // 50 days after the last refresh: still alive (60-day window)
      expect((await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: first.refreshToken } })).statusCode).toBe(200);
      offsetMs = 170 * DAY; // 70 days without use
      expect((await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: first.refreshToken } })).statusCode).toBe(401);
    });

    it('refuses unknown or malformed refresh tokens', async () => {
      const post = (refreshToken: unknown) => app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken } as object });
      expect((await post('x'.repeat(43))).statusCode).toBe(401);
      expect((await post('short')).statusCode).toBe(400);
      expect((await post({})).statusCode).toBe(400);
    });

    it('logout kills the session: refresh and the old access token stop working', async () => {
      const t = (await login('03001111111', codes['+923001111111']!.code)).json();
      const out = await app.inject({ method: 'POST', url: '/auth/logout', payload: { refreshToken: t.refreshToken } });
      expect(out.statusCode).toBe(204);
      expect((await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: t.refreshToken } })).statusCode).toBe(401);
      expect((await me(t.accessToken)).statusCode).toBe(401);
    });

    it('logout is idempotent and does not reveal whether a token existed', async () => {
      const r = await app.inject({ method: 'POST', url: '/auth/logout', payload: { refreshToken: 'nope-nope-nope' } });
      expect(r.statusCode).toBe(204);
    });

    it('refresh is refused with a plain 403 once the school is blocked', async () => {
      const t = (await login('03001111111', codes['+923001111111']!.code)).json();
      await db.update(s.schools).set({ planStatus: 'suspended' }).where(eq(s.schools.id, schoolId));
      const r = await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: t.refreshToken } });
      expect(r.statusCode).toBe(403);
    });

    it('two devices can be logged in at once (a new code each) and logging one out keeps the other', async () => {
      const a = (await login('03001111111', codes['+923001111111']!.code)).json();
      const [parent] = await db.select().from(s.users).where(eq(s.users.phone, '+923001111111'));
      await db.insert(s.loginCodes).values({
        schoolId,
        userId: parent!.id,
        codeHash: hashLoginCode(PEPPER, parent!.id, 'NEWC-2345'),
        expiresAt: new Date(Date.now() + DAY),
      });
      const b = (await login('03001111111', 'NEWC-2345')).json();
      await app.inject({ method: 'POST', url: '/auth/logout', payload: { refreshToken: a.refreshToken } });
      expect((await me(b.accessToken)).statusCode).toBe(200);
      expect((await me(a.accessToken)).statusCode).toBe(401);
    });
  });

  describe('rate limiting', () => {
    it('limits login attempts per phone number (also for numbers that do not exist)', async () => {
      const fresh = makeApp();
      const results: number[] = [];
      for (let i = 0; i < 16; i += 1) results.push((await login('03007777777', 'AAAA-AAAA', fresh)).statusCode);
      expect(results.slice(0, 15).every((c) => c === 401)).toBe(true);
      expect(results[15]).toBe(429);
      // a different number from the same IP is still fine
      expect((await login('03008888888', 'AAAA-AAAA', fresh)).statusCode).toBe(401);
      await fresh.close();
    });

    it('limits login requests per IP', async () => {
      const fresh = makeApp();
      const codesSeen = new Set<number>();
      for (let i = 0; i < 25; i += 1) codesSeen.add((await login(`030099900${String(i).padStart(2, '0')}`, 'AAAA-AAAA', fresh)).statusCode);
      expect(codesSeen.has(429)).toBe(true);
      await fresh.close();
    });
  });

  describe('withSchool (Row Level Security for the per-request school)', () => {
    it('only sees the given school and cannot touch sessions', async () => {
      const [other] = await db.insert(s.schools).values({ name: 'Other', slug: 'other-school', trialEndsAt: new Date(Date.now() + 30 * DAY) }).returning();
      await db.insert(s.vans).values({ schoolId: other!.id, name: 'Other van', plateNumber: 'ZZZ-9' });
      const mine = await withSchool(db, schoolId, (tx) => tx.select().from(s.vans));
      expect(mine.map((v) => v.name)).toEqual(['Van 1']);
      const theirs = await withSchool(db, other!.id, (tx) => tx.select().from(s.vans));
      expect(theirs.map((v) => v.name)).toEqual(['Other van']);
      const err = (await withSchool(db, schoolId, (tx) => tx.select().from(s.authSessions)).catch((e: unknown) => e)) as Error & { cause?: Error };
      expect(String(err.cause?.message ?? err.message)).toMatch(/permission denied/i);
    });

    it('rolls back and leaves the connection usable after an error', async () => {
      await expect(withSchool(db, schoolId, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
      const rows = (await db.execute(sql`SELECT count(*)::int AS n FROM vans`)) as unknown as { n: number }[];
      expect(rows[0]!.n).toBe(1); // owner connection again: sees everything, so role was reset
    });
  });
});
