/**
 * Database schema (PostgreSQL, Drizzle ORM). Guide section 3 lists the 8 tables.
 * After editing this file run `pnpm db:generate` to create a new SQL migration.
 *
 * Rules that cannot be expressed in SQL are enforced in the API layer:
 *  - children.parent_id / trips.driver_id / vans.driver_id must point to a user with the right role
 *  - a parent may only see the van of their own child, and only during an active trip
 *  - location rows older than the agreed retention period are deleted (see locations_received_at_idx)
 */
import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  check,
  doublePrecision,
  index,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// ---------- enums ----------
export const userRole = pgEnum('user_role', ['parent', 'driver', 'admin']);
export const tripStatus = pgEnum('trip_status', ['active', 'completed', 'timed_out']);
export const eventType = pgEnum('event_type', ['boarded', 'alighted']);
export const eventSource = pgEnum('event_source', ['nfc', 'manual']);
export const devicePlatform = pgEnum('device_platform', ['android', 'ios']);

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

// ---------- users ----------
// Admin pre-registers every parent/driver phone number (no self-signup, DECISIONS D-003).
// Login = Firebase phone OTP -> backend looks up the verified phone number here.
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    phone: text('phone').notNull().unique(), // E.164, e.g. +923001234567
    name: text('name').notNull(),
    role: userRole('role').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('users_phone_e164', sql`${t.phone} ~ '^\\+[1-9][0-9]{7,14}$'`)],
);

// ---------- vans ----------
export const vans = pgTable('vans', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  plateNumber: text('plate_number').notNull().unique(),
  // One driver per van. NULL until the admin links a driver.
  driverId: uuid('driver_id')
    .unique()
    .references(() => users.id, { onDelete: 'set null' }),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: createdAt(),
});

// ---------- children ----------
// Data minimisation (guide section 11): name and links only.
// MVP: one parent account per child record.
export const children = pgTable(
  'children',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    parentId: uuid('parent_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    vanId: uuid('van_id').references(() => vans.id, { onDelete: 'set null' }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index('children_parent_idx').on(t.parentId), index('children_van_idx').on(t.vanId)],
);

// ---------- trips ----------
export const trips = pgTable(
  'trips',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vanId: uuid('van_id')
      .notNull()
      .references(() => vans.id, { onDelete: 'restrict' }),
    driverId: uuid('driver_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    status: tripStatus('status').notNull().default('active'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => [
    check(
      'trips_status_ended_at',
      sql`(${t.status} = 'active' AND ${t.endedAt} IS NULL) OR (${t.status} <> 'active' AND ${t.endedAt} IS NOT NULL)`,
    ),
    // Location is visible only during an active trip, so there must never be two at once.
    uniqueIndex('trips_one_active_per_van').on(t.vanId).where(sql`${t.status} = 'active'`),
    uniqueIndex('trips_one_active_per_driver').on(t.driverId).where(sql`${t.status} = 'active'`),
    index('trips_van_started_idx').on(t.vanId, t.startedAt),
  ],
);

// ---------- locations ----------
// Highest-volume table. Rows are deleted after the retention period (decision still open).
export const locations = pgTable(
  'locations',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    tripId: uuid('trip_id')
      .notNull()
      .references(() => trips.id, { onDelete: 'cascade' }),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    accuracyM: real('accuracy_m'),
    speedMps: real('speed_mps'),
    headingDeg: real('heading_deg'),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(), // device clock
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(), // server clock
  },
  (t) => [
    check('locations_lat_range', sql`${t.lat} BETWEEN -90 AND 90`),
    check('locations_lng_range', sql`${t.lng} BETWEEN -180 AND 180`),
    check('locations_accuracy_range', sql`${t.accuracyM} IS NULL OR ${t.accuracyM} >= 0`),
    check('locations_speed_range', sql`${t.speedMps} IS NULL OR ${t.speedMps} >= 0`),
    check('locations_heading_range', sql`${t.headingDeg} IS NULL OR ${t.headingDeg} BETWEEN 0 AND 360`),
    // Offline queue (P6) may resend points; the same point must not be stored twice.
    uniqueIndex('locations_trip_recorded_at_uq').on(t.tripId, t.recordedAt),
    // Used by the retention cleanup job.
    index('locations_received_at_idx').on(t.receivedAt),
  ],
);

// ---------- nfc_tags ----------
export const nfcTags = pgTable(
  'nfc_tags',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    uid: text('uid').notNull(), // chip UID as upper-case hex, e.g. 04A1B2C3D4E5F6
    childId: uuid('child_id')
      .notNull()
      .references(() => children.id, { onDelete: 'cascade' }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  },
  (t) => [
    check('nfc_tags_uid_format', sql`${t.uid} ~ '^[0-9A-F]{8,20}$'`),
    // A UID may be re-registered after the old record is deactivated (lost/replaced chip).
    uniqueIndex('nfc_tags_active_uid_uq').on(t.uid).where(sql`${t.isActive}`),
    index('nfc_tags_child_idx').on(t.childId),
  ],
);

// ---------- events (board / alight) ----------
export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tripId: uuid('trip_id')
      .notNull()
      .references(() => trips.id, { onDelete: 'restrict' }),
    childId: uuid('child_id')
      .notNull()
      .references(() => children.id, { onDelete: 'restrict' }),
    type: eventType('type').notNull(),
    source: eventSource('source').notNull(),
    nfcTagId: uuid('nfc_tag_id').references(() => nfcTags.id, { onDelete: 'restrict' }),
    recordedBy: uuid('recorded_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    check('events_nfc_requires_tag', sql`${t.source} = 'manual' OR ${t.nfcTagId} IS NOT NULL`),
    index('events_trip_child_idx').on(t.tripId, t.childId, t.occurredAt),
    index('events_child_idx').on(t.childId),
  ],
);

// ---------- device_tokens (FCM) ----------
export const deviceTokens = pgTable(
  'device_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull().unique(),
    platform: devicePlatform('platform').notNull(),
    createdAt: createdAt(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('device_tokens_user_idx').on(t.userId)],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Van = typeof vans.$inferSelect;
export type Child = typeof children.$inferSelect;
export type Trip = typeof trips.$inferSelect;
export type LocationPoint = typeof locations.$inferSelect;
export type NfcTag = typeof nfcTags.$inferSelect;
export type TripEvent = typeof events.$inferSelect;
export type DeviceToken = typeof deviceTokens.$inferSelect;
