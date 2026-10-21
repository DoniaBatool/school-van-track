/**
 * Runs the real migration against a real PostgreSQL and checks that the database
 * itself rejects bad data. Skipped unless TEST_DATABASE_URL is set.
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
  });

  afterAll(async () => {
    await ctx?.close();
  });

  // ----- small factories -----
  const mkUser = async (role: 'parent' | 'driver' | 'admin' = 'parent') => {
    n += 1;
    const [u] = await db
      .insert(s.users)
      .values({ phone: `+9230000${String(n).padStart(5, '0')}`, name: `User ${n}`, role })
      .returning();
    return u!;
  };
  const mkVan = async (driverId?: string) => {
    n += 1;
    const [v] = await db
      .insert(s.vans)
      .values({ name: `Van ${n}`, plateNumber: `ABC-${n}`, driverId })
      .returning();
    return v!;
  };
  const mkTrip = async () => {
    const driver = await mkUser('driver');
    const van = await mkVan(driver.id);
    const [t] = await db.insert(s.trips).values({ vanId: van.id, driverId: driver.id }).returning();
    return { trip: t!, van, driver };
  };
  const mkChild = async () => {
    const parent = await mkUser('parent');
    const [c] = await db.insert(s.children).values({ name: 'Child', parentId: parent.id }).returning();
    return { child: c!, parent };
  };

  describe('users', () => {
    it('accepts a valid E.164 phone number', async () => {
      const u = await mkUser();
      expect(u.phone).toMatch(/^\+92/);
    });

    it.each(['03001234567', '+0123456789', '+92300', 'abc', '+92300123456789012'])(
      'rejects invalid phone %s',
      async (phone) => {
        await expectDbError(db.insert(s.users).values({ phone, name: 'X', role: 'parent' }), CHECK, 'users_phone_e164');
      },
    );

    it('rejects a duplicate phone number', async () => {
      const u = await mkUser();
      await expectDbError(
        db.insert(s.users).values({ phone: u.phone, name: 'Dup', role: 'parent' }),
        UNIQUE,
        'users_phone_unique',
      );
    });

    it('rejects an unknown role', async () => {
      await expectDbError(
        db.execute(sql`INSERT INTO users (phone, name, role) VALUES ('+923009999999', 'X', 'superuser')`),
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
        .values({ name: 'C', parentId: parent.id, vanId: van.id })
        .returning();
      await db.delete(s.vans).where(sql`${s.vans.id} = ${van.id}`);
      const [after] = await db.select().from(s.children).where(sql`${s.children.id} = ${child!.id}`);
      expect(after?.vanId).toBeNull();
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

  it('migrations can be applied twice without error', async () => {
    await runMigrations(url!);
  });
});
