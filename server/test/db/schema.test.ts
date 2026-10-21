import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from '../../src/db/schema.js';

const tables = {
  users: schema.users,
  children: schema.children,
  vans: schema.vans,
  trips: schema.trips,
  locations: schema.locations,
  nfcTags: schema.nfcTags,
  events: schema.events,
  deviceTokens: schema.deviceTokens,
};

const cfg = (t: (typeof tables)[keyof typeof tables]) => getTableConfig(t);
const colNames = (t: (typeof tables)[keyof typeof tables]) => cfg(t).columns.map((c) => c.name);

describe('schema: tables (guide section 3)', () => {
  it('defines exactly the 8 planned tables', () => {
    expect(
      Object.values(tables)
        .map((t) => cfg(t).name)
        .sort(),
    ).toEqual(
      ['children', 'device_tokens', 'events', 'locations', 'nfc_tags', 'trips', 'users', 'vans'].sort(),
    );
  });

  it('every table has a primary key column named id', () => {
    for (const t of Object.values(tables)) {
      const pk = cfg(t).columns.filter((c) => c.primary);
      expect(pk.map((c) => c.name)).toEqual(['id']);
    }
  });
});

describe('schema: enums', () => {
  it('has the expected values', () => {
    expect(schema.userRole.enumValues).toEqual(['parent', 'driver', 'admin']);
    expect(schema.tripStatus.enumValues).toEqual(['active', 'completed', 'timed_out']);
    expect(schema.eventType.enumValues).toEqual(['boarded', 'alighted']);
    expect(schema.eventSource.enumValues).toEqual(['nfc', 'manual']);
    expect(schema.devicePlatform.enumValues).toEqual(['android', 'ios']);
  });
});

describe('schema: users (no self-signup, phone is the login key)', () => {
  it('has phone, role and no password column', () => {
    const names = colNames(schema.users);
    expect(names).toEqual(expect.arrayContaining(['id', 'phone', 'name', 'role', 'is_active']));
    expect(names.some((n) => n.includes('password'))).toBe(false);
  });

  it('phone is unique and checked against E.164', () => {
    const phone = cfg(schema.users).columns.find((c) => c.name === 'phone')!;
    expect(phone.isUnique).toBe(true);
    expect(phone.notNull).toBe(true);
    expect(cfg(schema.users).checks.map((c) => c.name)).toContain('users_phone_e164');
  });
});

describe('schema: children data minimisation (guide section 11)', () => {
  it('stores only what the app needs', () => {
    expect(colNames(schema.children).sort()).toEqual(
      ['created_at', 'id', 'is_active', 'name', 'parent_id', 'van_id'].sort(),
    );
  });
});

describe('schema: foreign key delete rules', () => {
  it('children.parent_id restricts, children.van_id sets null', () => {
    const a = cfg(schema.children).foreignKeys.map((fk) => [fk.reference().columns[0]!.name, fk.onDelete]);
    expect(Object.fromEntries(a)).toEqual({ parent_id: 'restrict', van_id: 'set null' });
  });

  it('locations are removed with their trip; device tokens with their user', () => {
    expect(cfg(schema.locations).foreignKeys[0]!.onDelete).toBe('cascade');
    expect(cfg(schema.deviceTokens).foreignKeys[0]!.onDelete).toBe('cascade');
  });

  it('events (history) are never silently deleted', () => {
    for (const fk of cfg(schema.events).foreignKeys) {
      expect(fk.onDelete).toBe('restrict');
    }
  });
});

describe('schema: constraints that protect data', () => {
  const idx = (t: Parameters<typeof cfg>[0]) =>
    cfg(t).indexes.map((i) => i.config.name);

  it('one active trip per van and per driver', () => {
    expect(idx(schema.trips)).toEqual(
      expect.arrayContaining(['trips_one_active_per_van', 'trips_one_active_per_driver']),
    );
    expect(cfg(schema.trips).checks.map((c) => c.name)).toContain('trips_status_ended_at');
  });

  it('locations: coordinate range checks, de-duplication and retention index', () => {
    expect(cfg(schema.locations).checks.map((c) => c.name).sort()).toEqual(
      [
        'locations_accuracy_range',
        'locations_heading_range',
        'locations_lat_range',
        'locations_lng_range',
        'locations_speed_range',
      ].sort(),
    );
    expect(idx(schema.locations)).toEqual(
      expect.arrayContaining(['locations_trip_recorded_at_uq', 'locations_received_at_idx']),
    );
  });

  it('nfc tag uid is unique only while active, and format-checked', () => {
    expect(idx(schema.nfcTags)).toContain('nfc_tags_active_uid_uq');
    expect(cfg(schema.nfcTags).checks.map((c) => c.name)).toContain('nfc_tags_uid_format');
  });

  it('events: nfc events must reference a tag', () => {
    expect(cfg(schema.events).checks.map((c) => c.name)).toContain('events_nfc_requires_tag');
  });

  it('device token is globally unique', () => {
    const token = cfg(schema.deviceTokens).columns.find((c) => c.name === 'token')!;
    expect(token.isUnique).toBe(true);
  });

  it('vans: a driver can drive only one van', () => {
    const d = cfg(schema.vans).columns.find((c) => c.name === 'driver_id')!;
    expect(d.isUnique).toBe(true);
  });
});

describe('migrations', () => {
  const dir = join(import.meta.dirname, '..', '..', 'drizzle');
  const sqlFiles = readdirSync(dir).filter((f) => f.endsWith('.sql'));
  const sql = sqlFiles.map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');

  it('has at least one generated migration', () => {
    expect(sqlFiles.length).toBeGreaterThan(0);
  });

  it.each(['users', 'children', 'vans', 'trips', 'locations', 'nfc_tags', 'events', 'device_tokens'])(
    'creates table %s (run `pnpm db:generate` after changing the schema)',
    (name) => {
      expect(sql).toContain(`CREATE TABLE "${name}"`);
    },
  );

  it('contains the safety constraints', () => {
    for (const c of [
      'users_phone_e164',
      'trips_one_active_per_van',
      'locations_lat_range',
      'nfc_tags_active_uid_uq',
      'events_nfc_requires_tag',
    ]) {
      expect(sql).toContain(c);
    }
  });
});
