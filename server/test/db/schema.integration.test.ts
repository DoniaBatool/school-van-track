/**
 * Runs the real migrations against a real PostgreSQL and checks that the database
 * itself rejects bad data and keeps schools apart. Skipped unless TEST_DATABASE_URL is set.
 *
 * WARNING: this wipes the database in TEST_DATABASE_URL. Its name must end with "_test".
 * Start Postgres with `docker compose up -d`, then run `pnpm test:db`.
 */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import * as s from '../../src/db/schema.js';

const url = process.env.TEST_DATABASE_URL;

function assertSafeTestDatabase(u: string): void {
  const name = new URL(u).pathname.replace(/^\//, '');
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to wipe "${name}": TEST_DATABASE_URL must point to a database ending in _test`);
  }
}

/** Awaits a query that must fail and checks the PostgreSQL error code / constraint name. */
async function expectDbError(promise: PromiseLike<unknown>, codes: string[], constraint?: string): Promise<void> {
  let failure: unknown;
  try {
    await promise;
  } catch (e) {
    failure = e;
  }
  if (failure === undefined) expect.unreachable('the database accepted data it should have rejected');
  // Drizzle wraps the driver error; walk down to the PostgreSQL error.
  let err = failure as { code?: string; constraint_name?: string; cause?: unknown };
  while (!/^\d{5}$/.test(String(err.code ?? '')) && err.cause) err = err.cause as typeof err;
  expect(codes).toContain(err.code);
  if (constraint) expect(err.constraint_name).toBe(constraint);
}

const UNIQUE = ['23505'];
const CHECK = ['23514'];
const FK = ['23503', '23001']; // 23001 = restrict_violation

describe.skipIf(!url)('database constraints (real PostgreSQL)', () => {
  let ctx: ReturnType<typeof createDb>;
  let db: ReturnType<typeof createDb>['db'];
  let n = 0;

  beforeAll(async () => {
    assertSafeTestDatabase(url!);
    ctx = createDb(url!, { max: 2 });
    db = ctx.db;
    await db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
    await db.execute(sql`DROP SCHEMA public CASCADE`);
    await db.execute(sql`CREATE SCHEMA public`);
    await runMigrations(url!);
    school = await mkSchool();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  // ----- small factories -----
  type Role = 'parent' | 'driver' | 'school_admin' | 'super_admin';
  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
  let school: typeof s.schools.$inferSelect; // default school used when a test does not care

  const mkSchool = async (over: Partial<typeof s.schools.$inferInsert> = {}) => {
    n += 1;
    const [row] = await db
      .insert(s.schools)
      .values({
        name: `School ${n}`,
        slug: `school-${n}`,
        trialEndsAt: new Date(Date.now() + 30 * 86_400_000),
        ...over,
      })
      .returning();
    return row!;
  };
  const mkUser = async (role: Role = 'parent', schoolId: string | null = school.id) => {
    n += 1;
    const [u] = await db
      .insert(s.users)
      .values({
        phone: `+9230000${String(n).padStart(5, '0')}`,
        name: `User ${n}`,
        role,
        schoolId: role === 'super_admin' ? null : schoolId,
      })
      .returning();
    return u!;
  };
  const mkVan = async (driverId?: string, schoolId: string = school.id) => {
    n += 1;
    const [v] = await db
      .insert(s.vans)
      .values({ schoolId, name: `Van ${n}`, plateNumber: `ABC-${n}`, driverId })
      .returning();
    return v!;
  };
  const mkTrip = async (schoolId: string = school.id) => {
    const driver = await mkUser('driver', schoolId);
    const van = await mkVan(driver.id, schoolId);
    const [t] = await db.insert(s.trips).values({ vanId: van.id, driverId: driver.id }).returning();
    return { trip: t!, van, driver };
  };
  const mkChild = async (schoolId: string = school.id) => {
    const parent = await mkUser('parent', schoolId);
    const [c] = await db.insert(s.children).values({ schoolId, name: 'Child', parentId: parent.id }).returning();
    return { child: c!, parent };
  };
  const inOneHour = () => new Date(Date.now() + 3_600_000);

  describe('users', () => {
    it('accepts a valid E.164 phone number', async () => {
      const u = await mkUser();
      expect(u.phone).toMatch(/^\+92/);
    });

    it.each(['03001234567', '+0123456789', '+92300', 'abc', '+92300123456789012'])(
      'rejects invalid phone %s',
      async (phone) => {
        await expectDbError(
          db.insert(s.users).values({ phone, name: 'X', role: 'parent', schoolId: school.id }),
          CHECK,
          'users_phone_e164',
        );
      },
    );

    it('rejects a duplicate phone number', async () => {
      const u = await mkUser();
      await expectDbError(
        db.insert(s.users).values({ phone: u.phone, name: 'Dup', role: 'parent', schoolId: school.id }),
        UNIQUE,
        'users_phone_unique',
      );
    });

    it('rejects an unknown role', async () => {
      await expectDbError(
        db.execute(sql`INSERT INTO users (phone, name, role, school_id) VALUES ('+923009999999', 'X', 'superuser', ${school.id})`),
        ['22P02'],
      );
    });
  });

  describe('vans and children', () => {
    it('one driver cannot be assigned to two vans', async () => {
      const driver = await mkUser('driver');
      await mkVan(driver.id);
      await expectDbError(mkVan(driver.id), UNIQUE, 'vans_driver_id_unique');
    });

    it('a user with children cannot be deleted', async () => {
      const { parent } = await mkChild();
      await expectDbError(db.delete(s.users).where(sql`${s.users.id} = ${parent.id}`), FK);
    });

    it('deleting a van keeps the child and clears the link', async () => {
      const van = await mkVan();
      const parent = await mkUser();
      const [child] = await db
        .insert(s.children)
        .values({ schoolId: school.id, name: 'C', parentId: parent.id, vanId: van.id })
        .returning();
      await db.delete(s.vans).where(sql`${s.vans.id} = ${van.id}`);
      const [after] = await db.select().from(s.children).where(sql`${s.children.id} = ${child!.id}`);
      expect(after?.vanId).toBeNull();
      expect(after?.schoolId).toBe(school.id); // only the link is cleared, not the school
    });
  });

  describe('trips', () => {
    it('a second active trip for the same van is rejected', async () => {
      const { van } = await mkTrip();
      const other = await mkUser('driver');
      await expectDbError(
        db.insert(s.trips).values({ vanId: van.id, driverId: other.id }),
        UNIQUE,
        'trips_one_active_per_van',
      );
    });

    it('a driver cannot run two active trips', async () => {
      const { driver } = await mkTrip();
      const vanB = await mkVan();
      await expectDbError(
        db.insert(s.trips).values({ vanId: vanB.id, driverId: driver.id }),
        UNIQUE,
        'trips_one_active_per_driver',
      );
    });

    it('a new trip is allowed after the previous one is completed', async () => {
      const { trip, van, driver } = await mkTrip();
      await db
        .update(s.trips)
        .set({ status: 'completed', endedAt: new Date() })
        .where(sql`${s.trips.id} = ${trip.id}`);
      const [next] = await db.insert(s.trips).values({ vanId: van.id, driverId: driver.id }).returning();
      expect(next?.status).toBe('active');
    });

    it('completed without ended_at, or active with ended_at, is rejected', async () => {
      const driver = await mkUser('driver');
      const van = await mkVan(driver.id);
      await expectDbError(
        db.insert(s.trips).values({ vanId: van.id, driverId: driver.id, status: 'completed' }),
        CHECK,
        'trips_status_ended_at',
      );
      await expectDbError(
        db.insert(s.trips).values({ vanId: van.id, driverId: driver.id, status: 'active', endedAt: new Date() }),
        CHECK,
        'trips_status_ended_at',
      );
    });
  });

  describe('locations', () => {
    it('stores a valid point', async () => {
      const { trip } = await mkTrip();
      const [p] = await db
        .insert(s.locations)
        .values({ tripId: trip.id, lat: 24.8607, lng: 67.0011, recordedAt: new Date() })
        .returning();
      expect(p?.id).toBeGreaterThan(0);
    });

    it.each([
      ['lat too high', { lat: 91, lng: 0 }, 'locations_lat_range'],
      ['lat too low', { lat: -91, lng: 0 }, 'locations_lat_range'],
      ['lng too high', { lat: 0, lng: 181 }, 'locations_lng_range'],
      ['negative accuracy', { lat: 0, lng: 0, accuracyM: -1 }, 'locations_accuracy_range'],
      ['negative speed', { lat: 0, lng: 0, speedMps: -1 }, 'locations_speed_range'],
      ['heading over 360', { lat: 0, lng: 0, headingDeg: 361 }, 'locations_heading_range'],
    ])('rejects %s', async (_label, values, constraint) => {
      const { trip } = await mkTrip();
      await expectDbError(
        db.insert(s.locations).values({ tripId: trip.id, recordedAt: new Date(), ...values }),
        CHECK,
        constraint,
      );
    });

    it('rejects the same point sent twice (offline queue resend)', async () => {
      const { trip } = await mkTrip();
      const at = new Date('2026-10-19T10:00:00Z');
      await db.insert(s.locations).values({ tripId: trip.id, lat: 1, lng: 1, recordedAt: at });
      await expectDbError(
        db.insert(s.locations).values({ tripId: trip.id, lat: 1, lng: 1, recordedAt: at }),
        UNIQUE,
        'locations_trip_recorded_at_uq',
      );
    });

    it('rejects a point for a trip that does not exist', async () => {
      await expectDbError(
        db.insert(s.locations).values({
          tripId: '00000000-0000-4000-8000-000000000000',
          lat: 1,
          lng: 1,
          recordedAt: new Date(),
        }),
        FK,
      );
    });

    it('deleting a trip with no events removes its locations', async () => {
      const { trip } = await mkTrip();
      await db.insert(s.locations).values({ tripId: trip.id, lat: 1, lng: 1, recordedAt: new Date() });
      await db.delete(s.trips).where(sql`${s.trips.id} = ${trip.id}`);
      const rows = await db.select().from(s.locations).where(sql`${s.locations.tripId} = ${trip.id}`);
      expect(rows).toHaveLength(0);
    });
  });

  describe('nfc_tags', () => {
    it('rejects a malformed uid', async () => {
      const { child } = await mkChild();
      for (const uid of ['04a1b2c3d4', 'ZZZZZZZZ', '1234', '']) {
        await expectDbError(
          db.insert(s.nfcTags).values({ uid, childId: child.id }),
          CHECK,
          'nfc_tags_uid_format',
        );
      }
    });

    it('two active tags cannot share a uid, but a uid can be reused after deactivation', async () => {
      const a = await mkChild();
      const b = await mkChild();
      const uid = '04A1B2C3D4E5F6';
      const [first] = await db.insert(s.nfcTags).values({ uid, childId: a.child.id }).returning();
      await expectDbError(
        db.insert(s.nfcTags).values({ uid, childId: b.child.id }),
        UNIQUE,
        'nfc_tags_active_uid_uq',
      );
      await db
        .update(s.nfcTags)
        .set({ isActive: false, deactivatedAt: new Date() })
        .where(sql`${s.nfcTags.id} = ${first!.id}`);
      const [reused] = await db.insert(s.nfcTags).values({ uid, childId: b.child.id }).returning();
      expect(reused?.isActive).toBe(true);
    });
  });

  describe('events', () => {
    it('an NFC event needs a tag; a manual event does not', async () => {
      const { trip, driver } = await mkTrip();
      const { child } = await mkChild();
      await expectDbError(
        db.insert(s.events).values({
          tripId: trip.id,
          childId: child.id,
          type: 'boarded',
          source: 'nfc',
          recordedBy: driver.id,
        }),
        CHECK,
        'events_nfc_requires_tag',
      );
      const [manual] = await db
        .insert(s.events)
        .values({ tripId: trip.id, childId: child.id, type: 'boarded', source: 'manual', recordedBy: driver.id })
        .returning();
      expect(manual?.type).toBe('boarded');
    });

    it('a trip that has events cannot be deleted', async () => {
      const { trip, driver } = await mkTrip();
      const { child } = await mkChild();
      await db
        .insert(s.events)
        .values({ tripId: trip.id, childId: child.id, type: 'boarded', source: 'manual', recordedBy: driver.id });
      await expectDbError(db.delete(s.trips).where(sql`${s.trips.id} = ${trip.id}`), FK);
    });
  });

  describe('device_tokens', () => {
    it('token must be unique, and tokens vanish with their user', async () => {
      const u = await mkUser();
      await db.insert(s.deviceTokens).values({ userId: u.id, token: `tok-${u.id}`, platform: 'android' });
      await expectDbError(
        db.insert(s.deviceTokens).values({ userId: u.id, token: `tok-${u.id}`, platform: 'ios' }),
        UNIQUE,
        'device_tokens_token_unique',
      );
      await db.delete(s.users).where(sql`${s.users.id} = ${u.id}`);
      const left = await db.select().from(s.deviceTokens).where(sql`${s.deviceTokens.userId} = ${u.id}`);
      expect(left).toHaveLength(0);
    });
  });

  describe('schools and school settings', () => {
    it('stores a school with default plan, grace and retention', async () => {
      const sc = await mkSchool();
      expect(sc.planStatus).toBe('trial');
      expect(sc.graceDays).toBe(7);
      expect(sc.retentionDays).toBe(30);
    });

    it.each([
      ['uppercase slug', { slug: 'Bad-Slug' }, 'schools_slug_format'],
      ['slug with spaces', { slug: 'bad slug' }, 'schools_slug_format'],
      ['negative grace days', { graceDays: -1 }, 'schools_grace_days_range'],
      ['grace days over 90', { graceDays: 91 }, 'schools_grace_days_range'],
      ['zero retention days', { retentionDays: 0 }, 'schools_retention_days_range'],
      ['retention over 365 days', { retentionDays: 366 }, 'schools_retention_days_range'],
    ])('rejects %s', async (_label, over, constraint) => {
      await expectDbError(mkSchool(over), CHECK, constraint);
    });

    it('rejects a duplicate slug and an unknown plan status', async () => {
      const a = await mkSchool();
      await expectDbError(mkSchool({ slug: a.slug }), UNIQUE, 'schools_slug_unique');
      await expectDbError(
        db.execute(sql`UPDATE schools SET plan_status = 'free_forever' WHERE id = ${a.id}`),
        ['22P02'],
      );
    });

    it('a school that has users or vans cannot be deleted', async () => {
      const sc = await mkSchool();
      await mkUser('parent', sc.id);
      await expectDbError(db.delete(s.schools).where(sql`${s.schools.id} = ${sc.id}`), FK);
    });

    it('feature flags are unique per school and feature, and vanish with an empty school', async () => {
      const sc = await mkSchool();
      await db.insert(s.schoolFeatures).values({ schoolId: sc.id, feature: 'nfc', enabled: true });
      await expectDbError(
        db.insert(s.schoolFeatures).values({ schoolId: sc.id, feature: 'nfc' }),
        UNIQUE,
        'school_features_pk',
      );
      await db.delete(s.schools).where(sql`${s.schools.id} = ${sc.id}`);
      const left = await db.select().from(s.schoolFeatures).where(sql`${s.schoolFeatures.schoolId} = ${sc.id}`);
      expect(left).toHaveLength(0);
    });
  });

  describe('users and schools', () => {
    it('only super_admin may have no school', async () => {
      const su = await mkUser('super_admin');
      expect(su.schoolId).toBeNull();
      n += 1;
      await expectDbError(
        db.insert(s.users).values({ phone: `+9231000${String(n).padStart(5, '0')}`, name: 'P', role: 'parent' }),
        CHECK,
        'users_school_matches_role',
      );
      n += 1;
      await expectDbError(
        db
          .insert(s.users)
          .values({ phone: `+9231000${String(n).padStart(5, '0')}`, name: 'S', role: 'super_admin', schoolId: school.id }),
        CHECK,
        'users_school_matches_role',
      );
    });

    it('one phone number cannot be used in two schools (D-017)', async () => {
      const other = await mkSchool();
      const u = await mkUser('parent', school.id);
      await expectDbError(
        db.insert(s.users).values({ phone: u.phone, name: 'Same phone', role: 'parent', schoolId: other.id }),
        UNIQUE,
        'users_phone_unique',
      );
    });

    it('the same plate number may exist in two schools but not twice in one school', async () => {
      const a = await mkSchool();
      const b = await mkSchool();
      await db.insert(s.vans).values({ schoolId: a.id, name: 'V', plateNumber: 'SAME-1' });
      await db.insert(s.vans).values({ schoolId: b.id, name: 'V', plateNumber: 'SAME-1' });
      await expectDbError(
        db.insert(s.vans).values({ schoolId: a.id, name: 'V2', plateNumber: 'SAME-1' }),
        UNIQUE,
        'vans_school_plate_uq',
      );
    });

    it('deleting a driver unlinks the van but keeps the van in its school', async () => {
      const driver = await mkUser('driver');
      const van = await mkVan(driver.id);
      await db.delete(s.users).where(sql`${s.users.id} = ${driver.id}`);
      const [after] = await db.select().from(s.vans).where(sql`${s.vans.id} = ${van.id}`);
      expect(after?.driverId).toBeNull();
      expect(after?.schoolId).toBe(school.id);
    });
  });

  describe('links cannot cross schools (composite keys and triggers)', () => {
    let other: typeof s.schools.$inferSelect;
    beforeAll(async () => {
      other = await mkSchool();
    });

    it('a child cannot have a parent from another school', async () => {
      const foreignParent = await mkUser('parent', other.id);
      await expectDbError(
        db.insert(s.children).values({ schoolId: school.id, name: 'X', parentId: foreignParent.id }),
        FK,
        'children_parent_same_school_fk',
      );
    });

    it('a child cannot be put on a van of another school', async () => {
      const parent = await mkUser('parent', school.id);
      const foreignVan = await mkVan(undefined, other.id);
      await expectDbError(
        db.insert(s.children).values({ schoolId: school.id, name: 'X', parentId: parent.id, vanId: foreignVan.id }),
        FK,
        'children_van_same_school_fk',
      );
    });

    it('a van cannot have a driver from another school', async () => {
      const foreignDriver = await mkUser('driver', other.id);
      await expectDbError(mkVan(foreignDriver.id, school.id), FK, 'vans_driver_same_school_fk');
    });

    it('a login code cannot point at a user of another school', async () => {
      const foreignUser = await mkUser('parent', other.id);
      await expectDbError(
        db.insert(s.loginCodes).values({
          schoolId: school.id,
          userId: foreignUser.id,
          codeHash: 'h',
          expiresAt: inOneHour(),
        }),
        FK,
        'login_codes_user_same_school_fk',
      );
    });

    it('a trip cannot join a van and a driver of different schools', async () => {
      const van = await mkVan(undefined, school.id);
      const foreignDriver = await mkUser('driver', other.id);
      await expectDbError(
        db.insert(s.trips).values({ vanId: van.id, driverId: foreignDriver.id }),
        CHECK,
        'trips_driver_van_same_school',
      );
    });

    it('an event cannot mix trip, child and recorder from different schools', async () => {
      const { trip, driver } = await mkTrip(school.id);
      const foreign = await mkChild(other.id);
      await expectDbError(
        db.insert(s.events).values({
          tripId: trip.id,
          childId: foreign.child.id,
          type: 'boarded',
          source: 'manual',
          recordedBy: driver.id,
        }),
        CHECK,
        'events_same_school',
      );
      const { child } = await mkChild(school.id);
      const foreignDriver = await mkUser('driver', other.id);
      await expectDbError(
        db.insert(s.events).values({
          tripId: trip.id,
          childId: child.id,
          type: 'boarded',
          source: 'manual',
          recordedBy: foreignDriver.id,
        }),
        CHECK,
        'events_same_school',
      );
    });
  });

  describe('login codes (D-003 amendment, D-016)', () => {
    const mkCode = async (userId: string, over: Partial<typeof s.loginCodes.$inferInsert> = {}) => {
      const [c] = await db
        .insert(s.loginCodes)
        .values({ schoolId: school.id, userId, codeHash: 'hash', expiresAt: inOneHour(), ...over })
        .returning();
      return c!;
    };

    it('only one active code per user; a new one is allowed after the old one is revoked or used', async () => {
      const u = await mkUser();
      const first = await mkCode(u.id);
      await expectDbError(mkCode(u.id), UNIQUE, 'login_codes_one_active_per_user');
      await db.update(s.loginCodes).set({ revokedAt: new Date() }).where(sql`${s.loginCodes.id} = ${first.id}`);
      const second = await mkCode(u.id);
      await db.update(s.loginCodes).set({ usedAt: new Date() }).where(sql`${s.loginCodes.id} = ${second.id}`);
      const third = await mkCode(u.id);
      expect(third.failedAttempts).toBe(0);
      const history = await db.select().from(s.loginCodes).where(sql`${s.loginCodes.userId} = ${u.id}`);
      expect(history).toHaveLength(3); // old codes stay as audit history
    });

    it('different users can each have an active code', async () => {
      await mkCode((await mkUser()).id);
      await mkCode((await mkUser()).id);
    });

    it('rejects a code that expires before it is created, negative attempts, and used+revoked together', async () => {
      const u = await mkUser();
      await expectDbError(
        mkCode(u.id, { createdAt: new Date(), expiresAt: new Date(Date.now() - 1000) }),
        CHECK,
        'login_codes_expiry_after_creation',
      );
      await expectDbError(mkCode(u.id, { failedAttempts: -1 }), CHECK, 'login_codes_failed_attempts_range');
      await expectDbError(
        mkCode(u.id, { usedAt: new Date(), revokedAt: new Date() }),
        CHECK,
        'login_codes_not_used_and_revoked',
      );
    });

    it('codes vanish with their user; the issuer link is cleared when the issuer is deleted', async () => {
      const issuer = await mkUser('school_admin');
      const u = await mkUser();
      const c = await mkCode(u.id, { issuedBy: issuer.id });
      await db.delete(s.users).where(sql`${s.users.id} = ${issuer.id}`);
      const [afterIssuer] = await db.select().from(s.loginCodes).where(sql`${s.loginCodes.id} = ${c.id}`);
      expect(afterIssuer?.issuedBy).toBeNull();
      await db.delete(s.users).where(sql`${s.users.id} = ${u.id}`);
      const left = await db.select().from(s.loginCodes).where(sql`${s.loginCodes.id} = ${c.id}`);
      expect(left).toHaveLength(0);
    });
  });

  describe('row level security: schools cannot see each other (role van_track_app)', () => {
    let A: Awaited<ReturnType<typeof seedSchool>>;
    let B: Awaited<ReturnType<typeof seedSchool>>;

    async function seedSchool() {
      const sc = await mkSchool();
      const parent = await mkUser('parent', sc.id);
      const driver = await mkUser('driver', sc.id);
      const admin = await mkUser('school_admin', sc.id);
      const van = await mkVan(driver.id, sc.id);
      const [child] = await db
        .insert(s.children)
        .values({ schoolId: sc.id, name: 'Kid', parentId: parent.id, vanId: van.id })
        .returning();
      const [trip] = await db.insert(s.trips).values({ vanId: van.id, driverId: driver.id }).returning();
      await db.insert(s.locations).values({ tripId: trip!.id, lat: 24.86, lng: 67.0, recordedAt: new Date() });
      await db.insert(s.events).values({
        tripId: trip!.id,
        childId: child!.id,
        type: 'boarded',
        source: 'manual',
        recordedBy: driver.id,
      });
      n += 1;
      await db.insert(s.nfcTags).values({ uid: `AA${String(n).padStart(10, '0')}`, childId: child!.id });
      await db.insert(s.deviceTokens).values({ userId: parent.id, token: `tok-${parent.id}`, platform: 'android' });
      await db
        .insert(s.loginCodes)
        .values({ schoolId: sc.id, userId: parent.id, codeHash: 'h', issuedBy: admin.id, expiresAt: inOneHour() });
      await db.insert(s.schoolFeatures).values({ schoolId: sc.id, feature: 'nfc', enabled: true });
      return { school: sc, parent, driver, admin, van, child: child!, trip: trip! };
    }

    /** Runs fn like the API would: as the restricted role, with the school taken from the JWT. */
    async function asSchool<T>(schoolId: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
      return db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE van_track_app`);
        if (schoolId) await tx.execute(sql`SELECT set_config('app.school_id', ${schoolId}, true)`);
        return fn(tx);
      });
    }
    const count = async (tx: Tx, table: string) =>
      ((await tx.execute(sql.raw(`SELECT count(*)::int AS n FROM ${table}`)))[0] as { n: number }).n;

    const TABLES = [
      'schools',
      'school_features',
      'users',
      'vans',
      'children',
      'login_codes',
      'trips',
      'locations',
      'events',
      'nfc_tags',
      'device_tokens',
    ];

    beforeAll(async () => {
      A = await seedSchool();
      B = await seedSchool();
    });

    it('sees nothing when no school is set (fails closed)', async () => {
      await asSchool(null, async (tx) => {
        for (const t of TABLES) expect(await count(tx, t), t).toBe(0);
      });
    });

    it('sees only its own rows in every table', async () => {
      await asSchool(A.school.id, async (tx) => {
        const expected: Record<string, number> = {
          schools: 1,
          school_features: 1,
          users: 3,
          vans: 1,
          children: 1,
          login_codes: 1,
          trips: 1,
          locations: 1,
          events: 1,
          nfc_tags: 1,
          device_tokens: 1,
        };
        for (const t of TABLES) {
          // other tests also create rows in other schools, so only school A's rows may show up
          expect(await count(tx, t), t).toBe(expected[t]);
        }
        const vans = await tx.execute(sql`SELECT id FROM vans`);
        expect(vans.map((r) => r.id)).toEqual([A.van.id]);
      });
    });

    it('cannot read another school row by its id', async () => {
      await asSchool(A.school.id, async (tx) => {
        for (const [table, id] of [
          ['vans', B.van.id],
          ['children', B.child.id],
          ['users', B.parent.id],
          ['trips', B.trip.id],
          ['schools', B.school.id],
        ] as const) {
          const rows = await tx.execute(sql.raw(`SELECT id FROM ${table} WHERE id = '${id}'`));
          expect(rows, table).toHaveLength(0);
        }
      });
    });

    it('cannot change or delete another school rows (0 rows affected)', async () => {
      await asSchool(A.school.id, async (tx) => {
        const upd = await tx.execute(sql`UPDATE vans SET name = 'hacked' WHERE id = ${B.van.id} RETURNING id`);
        expect(upd).toHaveLength(0);
        const del = await tx.execute(sql`DELETE FROM children WHERE id = ${B.child.id} RETURNING id`);
        expect(del).toHaveLength(0);
        const trip = await tx.execute(sql`UPDATE trips SET status = 'timed_out', ended_at = now() WHERE id = ${B.trip.id} RETURNING id`);
        expect(trip).toHaveLength(0);
      });
      const [van] = await db.select().from(s.vans).where(sql`${s.vans.id} = ${B.van.id}`);
      expect(van?.name).not.toBe('hacked');
    });

    it('cannot insert rows into another school', async () => {
      await expectDbError(
        asSchool(A.school.id, (tx) =>
          tx.insert(s.vans).values({ schoolId: B.school.id, name: 'Sneaky', plateNumber: 'SNEAK-1' }),
        ),
        ['42501'],
      );
      await expectDbError(
        asSchool(A.school.id, (tx) =>
          tx.insert(s.trips).values({ vanId: B.van.id, driverId: A.driver.id }),
        ),
        ['42501', '23514'],
      );
      await expectDbError(
        asSchool(A.school.id, (tx) =>
          tx
            .insert(s.locations)
            .values({ tripId: B.trip.id, lat: 1, lng: 1, recordedAt: new Date('2026-01-01T00:00:00Z') }),
        ),
        ['42501'],
      );
    });

    it('can write inside its own school', async () => {
      await asSchool(A.school.id, async (tx) => {
        const [van] = await tx
          .insert(s.vans)
          .values({ schoolId: A.school.id, name: 'Own', plateNumber: `OWN-${++n}` })
          .returning();
        expect(van?.schoolId).toBe(A.school.id);
      });
    });

    it('cannot change school settings or feature flags (super admin only)', async () => {
      await expectDbError(
        asSchool(A.school.id, (tx) => tx.execute(sql`UPDATE schools SET plan_status = 'active' WHERE id = ${A.school.id}`)),
        ['42501'],
      );
      await expectDbError(
        asSchool(A.school.id, (tx) =>
          tx.execute(sql`UPDATE school_features SET enabled = false WHERE school_id = ${A.school.id}`),
        ),
        ['42501'],
      );
      await expectDbError(
        asSchool(A.school.id, (tx) => tx.execute(sql`DELETE FROM schools WHERE id = ${A.school.id}`)),
        ['42501'],
      );
    });

    it('a malformed school id is rejected instead of matching everything', async () => {
      await expectDbError(
        db.transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL ROLE van_track_app`);
          await tx.execute(sql`SELECT set_config('app.school_id', 'not-a-uuid', true)`);
          await tx.execute(sql`SELECT id FROM vans`);
        }),
        ['22P02'],
      );
    });

    it('the school setting does not leak to the next transaction', async () => {
      const ownVans = (await db.select().from(s.vans).where(sql`${s.vans.schoolId} = ${A.school.id}`)).length;
      await asSchool(A.school.id, async (tx) => {
        expect(await count(tx, 'vans')).toBe(ownVans);
      });
      await asSchool(null, async (tx) => {
        expect(await count(tx, 'vans')).toBe(0);
      });
    });
  });

  it('migrations can be applied twice without error', async () => {
    await runMigrations(url!);
  });
});
