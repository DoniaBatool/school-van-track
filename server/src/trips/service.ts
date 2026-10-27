import { and, desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { children, locations, trips, vans } from '../db/schema.js';
import { withSchool } from '../db/scoped.js';

export interface TripView {
  id: string;
  vanId: string;
  status: 'active' | 'completed' | 'timed_out';
  startedAt: string;
  endedAt: string | null;
}

export interface PointInput {
  lat: number;
  lng: number;
  accuracyM?: number;
  speedMps?: number;
  headingDeg?: number;
  recordedAt: string;
}

export interface PositionView {
  lat: number;
  lng: number;
  accuracyM: number | null;
  speedMps: number | null;
  headingDeg: number | null;
  recordedAt: string;
}

/** Device clocks are wrong sometimes: a point this far in the future, or older than the limits below, is ignored. */
export const MAX_FUTURE_MS = 2 * 60_000;
export const MAX_POINT_AGE_BEFORE_TRIP_MS = 60_000;
const PG_UNIQUE_VIOLATION = '23505';

function tripView(t: typeof trips.$inferSelect): TripView {
  return {
    id: t.id,
    vanId: t.vanId,
    status: t.status,
    startedAt: t.startedAt.toISOString(),
    endedAt: t.endedAt ? t.endedAt.toISOString() : null,
  };
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === PG_UNIQUE_VIOLATION || e?.cause?.code === PG_UNIQUE_VIOLATION;
}

export type StartResult = { kind: 'started' | 'already_active'; trip: TripView } | { kind: 'no_van' };
export type EndResult = { kind: 'ended'; trip: TripView } | { kind: 'no_active_trip' };
export type StoreResult =
  | { kind: 'stored'; stored: number; ignored: number; vanId: string; tripId: string; latest: PositionView | null }
  | { kind: 'no_active_trip' };
export type ChildLocation =
  | { kind: 'not_found' }
  | { kind: 'ok'; child: { id: string; name: string }; van: { id: string; name: string } | null; tripActive: boolean; position: PositionView | null };

/**
 * Trip and location rules. Every query runs through withSchool, so Row Level Security limits it to the caller's school,
 * and the user id always comes from the verified login, never from the request.
 */
export class TripService {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Idempotent: if the driver already has an active trip it is returned, so a retry after a lost response is safe. */
  async startTrip(schoolId: string, driverId: string): Promise<StartResult> {
    const attempt = () =>
      withSchool(this.db, schoolId, async (tx): Promise<StartResult> => {
        const [van] = await tx.select().from(vans).where(and(eq(vans.driverId, driverId), eq(vans.isActive, true))).limit(1);
        if (!van) return { kind: 'no_van' };
        const [existing] = await tx.select().from(trips).where(and(eq(trips.driverId, driverId), eq(trips.status, 'active'))).limit(1);
        if (existing) return { kind: 'already_active', trip: tripView(existing) };
        const [created] = await tx.insert(trips).values({ vanId: van.id, driverId, startedAt: this.now() }).returning();
        return { kind: 'started', trip: tripView(created!) };
      });
    try {
      return await attempt();
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      return attempt(); // two requests raced; the second now finds the first one's trip
    }
  }

  async activeTrip(schoolId: string, driverId: string): Promise<TripView | null> {
    return withSchool(this.db, schoolId, async (tx) => {
      const [t] = await tx.select().from(trips).where(and(eq(trips.driverId, driverId), eq(trips.status, 'active'))).limit(1);
      return t ? tripView(t) : null;
    });
  }

  async endTrip(schoolId: string, driverId: string): Promise<EndResult> {
    return withSchool(this.db, schoolId, async (tx): Promise<EndResult> => {
      const [t] = await tx
        .update(trips)
        .set({ status: 'completed', endedAt: this.now() })
        .where(and(eq(trips.driverId, driverId), eq(trips.status, 'active')))
        .returning();
      return t ? { kind: 'ended', trip: tripView(t) } : { kind: 'no_active_trip' };
    });
  }

  /** Stores a batch of points for the driver's active trip. Re-sent points (offline queue) are skipped, not errors. */
  async storePoints(schoolId: string, driverId: string, points: PointInput[]): Promise<StoreResult> {
    const now = this.now();
    return withSchool(this.db, schoolId, async (tx): Promise<StoreResult> => {
      const [trip] = await tx.select().from(trips).where(and(eq(trips.driverId, driverId), eq(trips.status, 'active'))).limit(1);
      if (!trip) return { kind: 'no_active_trip' };
      const earliest = trip.startedAt.getTime() - MAX_POINT_AGE_BEFORE_TRIP_MS;
      const latest = now.getTime() + MAX_FUTURE_MS;
      const rows = points
        .map((p) => ({ p, at: new Date(p.recordedAt) }))
        .filter(({ at }) => !Number.isNaN(at.getTime()) && at.getTime() >= earliest && at.getTime() <= latest)
        .map(({ p, at }) => ({
          tripId: trip.id,
          lat: p.lat,
          lng: p.lng,
          accuracyM: p.accuracyM ?? null,
          speedMps: p.speedMps ?? null,
          headingDeg: p.headingDeg ?? null,
          recordedAt: at,
          receivedAt: now,
        }));
      let stored = 0;
      if (rows.length > 0) {
        const inserted = await tx
          .insert(locations)
          .values(rows)
          .onConflictDoNothing({ target: [locations.tripId, locations.recordedAt] })
          .returning({ id: locations.id });
        stored = inserted.length;
      }
      const newest = rows.reduce<(typeof rows)[number] | null>((a, r) => (!a || r.recordedAt > a.recordedAt ? r : a), null);
      const latestPos = newest
        ? { lat: newest.lat, lng: newest.lng, accuracyM: newest.accuracyM, speedMps: newest.speedMps, headingDeg: newest.headingDeg, recordedAt: newest.recordedAt.toISOString() }
        : null;
      return { kind: 'stored', stored, ignored: points.length - stored, vanId: trip.vanId, tripId: trip.id, latest: latestPos };
    });
  }

  async myChildren(schoolId: string, parentId: string): Promise<{ id: string; name: string; van: { id: string; name: string } | null; tripActive: boolean }[]> {
    return withSchool(this.db, schoolId, async (tx) => {
      const rows = await tx
        .select({ id: children.id, name: children.name, vanId: vans.id, vanName: vans.name })
        .from(children)
        .leftJoin(vans, and(eq(children.vanId, vans.id), eq(vans.isActive, true)))
        .where(and(eq(children.parentId, parentId), eq(children.isActive, true)));
      const out = [];
      for (const r of rows) {
        let tripActive = false;
        if (r.vanId) {
          const [t] = await tx.select({ id: trips.id }).from(trips).where(and(eq(trips.vanId, r.vanId), eq(trips.status, 'active'))).limit(1);
          tripActive = Boolean(t);
        }
        out.push({ id: r.id, name: r.name, van: r.vanId ? { id: r.vanId, name: r.vanName! } : null, tripActive });
      }
      return out;
    });
  }

  /**
   * Guide section 11: a parent sees only their OWN child's van, and only while a trip is active.
   * A child of another parent gives the same "not found" as a child that does not exist.
   */
  async childLocation(schoolId: string, parentId: string, childId: string): Promise<ChildLocation> {
    return withSchool(this.db, schoolId, async (tx): Promise<ChildLocation> => {
      const [child] = await tx
        .select()
        .from(children)
        .where(and(eq(children.id, childId), eq(children.parentId, parentId), eq(children.isActive, true)))
        .limit(1);
      if (!child) return { kind: 'not_found' };
      const base = { kind: 'ok' as const, child: { id: child.id, name: child.name } };
      if (!child.vanId) return { ...base, van: null, tripActive: false, position: null };
      const [van] = await tx.select().from(vans).where(and(eq(vans.id, child.vanId), eq(vans.isActive, true))).limit(1);
      if (!van) return { ...base, van: null, tripActive: false, position: null };
      const vanView = { id: van.id, name: van.name };
      const [trip] = await tx.select().from(trips).where(and(eq(trips.vanId, van.id), eq(trips.status, 'active'))).limit(1);
      if (!trip) return { ...base, van: vanView, tripActive: false, position: null };
      const [p] = await tx.select().from(locations).where(eq(locations.tripId, trip.id)).orderBy(desc(locations.recordedAt)).limit(1);
      const position = p
        ? { lat: p.lat, lng: p.lng, accuracyM: p.accuracyM, speedMps: p.speedMps, headingDeg: p.headingDeg, recordedAt: p.recordedAt.toISOString() }
        : null;
      return { ...base, van: vanView, tripActive: true, position };
    });
  }
}
