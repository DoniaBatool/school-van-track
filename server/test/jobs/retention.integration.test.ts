/**
 * Cleanup jobs against a real PostgreSQL. Skipped unless TEST_DATABASE_URL is set.
 * WARNING: wipes the database in TEST_DATABASE_URL (its name must end with "_test").
 */
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import * as s from '../../src/db/schema.js';
import { purgeDeadSessions, purgeOldLocations } from '../../src/jobs/retention.js';

const url = process.env.TEST_DATABASE_URL;
const DAY = 86_400_000;
const NOW = new Date('2026-11-15T12:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

describe.skipIf(!url)('retention cleanup (real PostgreSQL)', () => {
  let ctx: ReturnType<typeof createDb>;
  let db: ReturnType<typeof createDb>['db'];
  let tripA: string;
  let tripB: string;

  const locs = async (tripId: string) =>
    ((await db.execute(sql`SELECT count(*)::int AS n FROM locations WHERE trip_id = ${tripId}`)) as unknown as { n: number }[])[0]!.n;
  const addPoints = async (tripId: string, receivedDaysAgo: number[]) => {
    await db.insert(s.locations).values(
      receivedDaysAgo.map((d, i) => ({ tripId, lat: 24.8, lng: 67, recordedAt: new Date(ago(d).getTime() + i * 1000), receivedAt: ago(d) })),
    );
  };

  beforeAll(async () => {
    const name = new URL(url!).pathname.replace(/^\//, '');
    if (!name.endsWith('_test')) throw new Error(`Refusing to wipe "${name}": must end in _test`);
    ctx = createDb(url!, { max: 2 });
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
    const mk = async (slug: string, retentionDays: number, phone: string, plate: string) => {
      const [school] = await db.insert(s.schools).values({ name: slug, slug, retentionDays, trialEndsAt: new Date(NOW.getTime() + 30 * DAY) }).returning();
      const [driver] = await db.insert(s.users).values({ schoolId: school!.id, phone, name: 'D', role: 'driver' }).returning();
      const [van] = await db.insert(s.vans).values({ schoolId: school!.id, name: 'V', plateNumber: plate, driverId: driver!.id }).returning();
      const [trip] = await db
        .insert(s.trips)
        .values({ vanId: van!.id, driverId: driver!.id, status: 'completed', startedAt: ago(100), endedAt: ago(99) })
        .returning();
      return trip!.id;
    };
    tripA = await mk('school-a', 30, '+923001111111', 'A-1'); // default 30 days
    tripB = await mk('school-b', 7, '+923002222222', 'B-1'); // this school agreed 7 days
  });

  it('deletes points older than each school\'s own retention period and keeps the rest', async () => {
    await addPoints(tripA, [40, 31, 29, 1]); // 30-day school: two old, two fresh
    await addPoints(tripB, [10, 8, 6, 0.1]); // 7-day school: two old, two fresh
    expect(await purgeOldLocations(db, NOW)).toBe(4);
    expect(await locs(tripA)).toBe(2);
    expect(await locs(tripB)).toBe(2);
    const left = (await db.select().from(s.locations).where(eq(s.locations.tripId, tripB))).map((l) => l.receivedAt.getTime());
    expect(Math.min(...left)).toBeGreaterThan(ago(7).getTime());
  });

  it('the cutoff is exact: a point just inside the period stays, just outside goes', async () => {
    await db.insert(s.locations).values([
      { tripId: tripA, lat: 1, lng: 1, recordedAt: ago(40), receivedAt: new Date(ago(30).getTime() + 60_000) },
      { tripId: tripA, lat: 1, lng: 1, recordedAt: ago(41), receivedAt: new Date(ago(30).getTime() - 60_000) },
    ]);
    expect(await purgeOldLocations(db, NOW)).toBe(1);
    expect(await locs(tripA)).toBe(1);
  });

  it('works through more rows than one batch, and a second run deletes nothing', async () => {
    await addPoints(tripA, Array.from({ length: 7 }, (_, i) => 40 + i));
    expect(await purgeOldLocations(db, NOW, 3)).toBe(7);
    expect(await locs(tripA)).toBe(0);
    expect(await purgeOldLocations(db, NOW, 3)).toBe(0);
  });

  it('changing a school\'s retention changes what is deleted', async () => {
    await addPoints(tripA, [20, 3]);
    await db.update(s.schools).set({ retentionDays: 14 }).where(eq(s.schools.slug, 'school-a'));
    expect(await purgeOldLocations(db, NOW)).toBe(1);
    expect(await locs(tripA)).toBe(1);
  });

  it('keeps the trip rows themselves and does nothing on an empty table', async () => {
    expect(await purgeOldLocations(db, NOW)).toBe(0);
    await addPoints(tripA, [60]);
    await purgeOldLocations(db, NOW);
    expect(((await db.execute(sql`SELECT count(*)::int AS n FROM trips`)) as unknown as { n: number }[])[0]!.n).toBe(2);
  });

  it('removes login sessions that died more than 30 days ago, and only those', async () => {
    const [u] = await db.select().from(s.users).limit(1);
    const mk = (hash: string, expiresDaysAgo: number, revokedDaysAgo: number | null) => ({
      userId: u!.id,
      tokenHash: hash,
      createdAt: ago(200),
      expiresAt: expiresDaysAgo >= 0 ? ago(expiresDaysAgo) : new Date(NOW.getTime() - expiresDaysAgo * DAY),
      revokedAt: revokedDaysAgo === null ? null : ago(revokedDaysAgo),
    });
    await db.insert(s.authSessions).values([
      mk('expired-long-ago', 40, null),
      mk('expired-recently', 5, null),
      mk('revoked-long-ago', -90, 45),
      mk('revoked-recently', -90, 2),
      mk('alive', -90, null),
    ]);
    expect(await purgeDeadSessions(db, NOW)).toBe(2);
    const left = (await db.select().from(s.authSessions)).map((x) => x.tokenHash).sort();
    expect(left).toEqual(['alive', 'expired-recently', 'revoked-recently']);
  });
});
