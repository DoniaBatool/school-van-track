/**
 * Runs the seed against a real PostgreSQL. Skipped unless TEST_DATABASE_URL is set.
 * WARNING: wipes the database in TEST_DATABASE_URL (its name must end with "_test").
 */
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import * as s from '../../src/db/schema.js';
import { verifyLoginCode } from '../../src/seed/codes.js';
import { SeedError, buildPlan } from '../../src/seed/plan.js';
import { runSeed, type SeedInput } from '../../src/seed/run.js';

const url = process.env.TEST_DATABASE_URL;
const PEPPER = 'x'.repeat(48);
const HEAD = 'parent_name,parent_phone,child_name,van_name,van_plate,driver_name,driver_phone\n';
const CSV =
  `${HEAD}Pa One,03001111111,Kid A,Van 1,ABC-1,Dr One,03009999991\n` +
  `Pa One,03001111111,Kid B,Van 1,ABC-1,Dr One,03009999991\n` +
  `Pa Two,03002222222,Kid C,Van 1,ABC-1,Dr One,03009999991\n` +
  `Pa Three,03003333333,Kid D,,,,\n`;

describe.skipIf(!url)('seed script (real PostgreSQL)', () => {
  let ctx: ReturnType<typeof createDb>;
  let db: ReturnType<typeof createDb>['db'];
  const base = (over: Partial<SeedInput> = {}): SeedInput => ({
    school: { name: 'Meritorious School', slug: 'meritorious-school', trialEndsAt: new Date('2027-01-31T23:59:59+05:00') },
    superAdmin: { name: 'Donia', phone: '+923180736608' },
    plan: buildPlan(CSV),
    pepper: PEPPER,
    codeTtlDays: 7,
    reissue: false,
    ...over,
  });
  const count = async (table: string) =>
    ((await db.execute(sql.raw(`SELECT count(*)::int AS n FROM ${table}`)))[0] as { n: number }).n;

  beforeAll(async () => {
    const name = new URL(url!).pathname.replace(/^\//, '');
    if (!name.endsWith('_test')) throw new Error(`Refusing to wipe "${name}": must end in _test`);
    ctx = createDb(url!, { max: 2 });
    db = ctx.db;
    await db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
    await db.execute(sql`DROP SCHEMA public CASCADE`);
    await db.execute(sql`CREATE SCHEMA public`);
    await runMigrations(url!);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  it('creates the school, super admin, people, van, children and one code per parent/driver', async () => {
    const r = await runSeed(db, base());
    expect(r.schoolCreated).toBe(true);
    expect(r.superAdminCreated).toBe(true);
    expect(r.created).toEqual({ parents: 3, drivers: 1, vans: 1, children: 4 });
    expect(r.codes).toHaveLength(4);

    const [school] = await db.select().from(s.schools);
    expect(school).toMatchObject({ name: 'Meritorious School', slug: 'meritorious-school', planStatus: 'trial', graceDays: 7, retentionDays: 30 });
    const features = await db.select().from(s.schoolFeatures);
    expect(features).toHaveLength(3);
    expect(features.every((f) => f.enabled === false)).toBe(true);

    const [admin] = await db.select().from(s.users).where(eq(s.users.phone, '+923180736608'));
    expect(admin).toMatchObject({ role: 'super_admin', schoolId: null });
    expect(await count('users')).toBe(5); // super admin + 3 parents + 1 driver
    expect((await db.select().from(s.users).where(eq(s.users.role, 'parent'))).every((u) => u.schoolId === school!.id)).toBe(true);

    const [van] = await db.select().from(s.vans);
    const [driver] = await db.select().from(s.users).where(eq(s.users.role, 'driver'));
    expect(van).toMatchObject({ plateNumber: 'ABC-1', driverId: driver!.id, schoolId: school!.id });
    const kids = await db.select().from(s.children);
    expect(kids.filter((k) => k.vanId === van!.id)).toHaveLength(3);
    expect(kids.find((k) => k.name === 'Kid D')!.vanId).toBeNull();
  });

  it('stores only hashes: the plain code is not in the database, and verifies for the right user only', async () => {
    const r = await runSeed(db, base({ reissue: true }));
    const stored = await db.select().from(s.loginCodes);
    const dump = JSON.stringify(stored);
    for (const c of r.codes) {
      expect(dump).not.toContain(c.code);
      expect(dump).not.toContain(c.code.replace('-', ''));
      const row = stored.find((x) => x.userId === c.userId && x.revokedAt === null)!;
      expect(verifyLoginCode(PEPPER, c.userId, c.code, row.codeHash)).toBe(true);
      const other = r.codes.find((x) => x.userId !== c.userId)!;
      expect(verifyLoginCode(PEPPER, other.userId, c.code, row.codeHash)).toBe(false);
      expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
      expect(c.whatsappUrl).toContain(`wa.me/${c.phone.slice(1)}`);
    }
  });

  it('running again with the same file changes nothing and issues no new codes', async () => {
    const before = { users: await count('users'), vans: await count('vans'), children: await count('children'), codes: await count('login_codes') };
    const r = await runSeed(db, base());
    expect(r.schoolCreated).toBe(false);
    expect(r.superAdminCreated).toBe(false);
    expect(r.created).toEqual({ parents: 0, drivers: 0, vans: 0, children: 0 });
    expect(r.codes).toHaveLength(0);
    expect(r.skippedCodes).toHaveLength(4);
    expect({ users: await count('users'), vans: await count('vans'), children: await count('children'), codes: await count('login_codes') }).toEqual(before);
  });

  it('--reissue revokes the old active code and keeps it as history; only one active code remains per person', async () => {
    const r = await runSeed(db, base({ reissue: true }));
    expect(r.codes).toHaveLength(4);
    const rows = await db.select().from(s.loginCodes);
    for (const c of r.codes) {
      const mine = rows.filter((x) => x.userId === c.userId);
      expect(mine.filter((x) => x.usedAt === null && x.revokedAt === null)).toHaveLength(1);
      expect(mine.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('an expired, unused code is replaced; someone who already logged in gets no new code', async () => {
    const [parent] = await db.select().from(s.users).where(eq(s.users.phone, '+923001111111'));
    const [other] = await db.select().from(s.users).where(eq(s.users.phone, '+923002222222'));
    // expire the parent's active code in the past (created before it)
    await db.execute(sql`UPDATE login_codes SET created_at = now() - interval '10 days', expires_at = now() - interval '3 days' WHERE user_id = ${parent!.id} AND used_at IS NULL AND revoked_at IS NULL`);
    // the other one has logged in
    await db.execute(sql`UPDATE login_codes SET used_at = now() WHERE user_id = ${other!.id} AND used_at IS NULL AND revoked_at IS NULL`);
    const r = await runSeed(db, base());
    expect(r.codes.map((c) => c.phone)).toEqual(['+923001111111']);
    expect(r.skippedCodes.find((k) => k.phone === '+923002222222')!.reason).toMatch(/logged in/);
  });

  it('a child moved to another van in the file is updated', async () => {
    const csv =
      `${HEAD}Pa One,03001111111,Kid A,Van 1,ABC-1,Dr One,03009999991\n` +
      `Pa One,03001111111,Kid B,,,,\n` +
      `Pa Two,03002222222,Kid C,Van 1,ABC-1,Dr One,03009999991\n` +
      `Pa Three,03003333333,Kid D,,,,\n`;
    const r = await runSeed(db, base({ plan: buildPlan(csv) }));
    expect(r.childrenMoved).toBe(1);
    const [kid] = await db.select().from(s.children).where(eq(s.children.name, 'Kid B'));
    expect(kid!.vanId).toBeNull();
  });

  it('a conflicting file stops the whole run and changes nothing', async () => {
    const before = { users: await count('users'), vans: await count('vans'), children: await count('children'), codes: await count('login_codes') };
    // existing van ABC-1 would get a different driver, after a new parent was already added in the same run
    const csv = `${HEAD}Pa New,03004444444,Kid Z,,,,\nPa One,03001111111,Kid A,Van 1,ABC-1,Other Driver,03009999992\n`;
    await expect(runSeed(db, base({ plan: buildPlan(csv) }))).rejects.toBeInstanceOf(SeedError);
    expect({ users: await count('users'), vans: await count('vans'), children: await count('children'), codes: await count('login_codes') }).toEqual(before);
  });

  it('refuses to turn an existing user of another role or school into a different role', async () => {
    const csv = `${HEAD}Dr One,03009999991,Kid Q,,,,\n`; // Dr One is a driver, now listed as a parent
    await expect(runSeed(db, base({ plan: buildPlan(csv) }))).rejects.toThrow(/cannot be used as a parent/);
    const other = `${HEAD}Pa One,03001111111,Kid A,,,,\n`;
    await expect(
      runSeed(db, base({ plan: buildPlan(other), school: { name: 'Other School', slug: 'other-school', trialEndsAt: new Date('2027-02-01T00:00:00Z') } })),
    ).rejects.toThrow(/another school or role/);
    expect(await count('schools')).toBe(1); // the second school was rolled back too
  });

  it('a super admin phone that belongs to a normal user is refused', async () => {
    await expect(runSeed(db, base({ superAdmin: { name: 'X', phone: '+923001111111' } }))).rejects.toThrow(/not a super_admin/);
  });

  it('warns when an existing person has a different name in the file', async () => {
    const csv = `${HEAD}Pa Uno,03001111111,Kid A,Van 1,ABC-1,Dr One,03009999991\n`;
    const r = await runSeed(db, base({ plan: buildPlan(csv) }));
    expect(r.warnings.join()).toMatch(/already registered as "Pa One"/);
  });
});
