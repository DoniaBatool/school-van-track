import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';

const BATCH = 5000;
const DAY_MS = 86_400_000;

/**
 * Deletes location points older than each school's retention period (schools.retention_days, default 30; D-021).
 * Runs on the privileged connection (it must see every school). Deletes in batches so it never locks the table for long.
 * Returns the number of rows deleted.
 */
export async function purgeOldLocations(db: Db, now: Date = new Date(), batch = BATCH): Promise<number> {
  let total = 0;
  for (;;) {
    const res = (await db.execute(sql`
      WITH doomed AS (
        SELECT l.id
        FROM locations l
        JOIN trips t ON t.id = l.trip_id
        JOIN vans v ON v.id = t.van_id
        JOIN schools sc ON sc.id = v.school_id
        WHERE l.received_at < ${now.toISOString()}::timestamptz - make_interval(days => sc.retention_days)
        LIMIT ${batch}
      ), gone AS (DELETE FROM locations WHERE id IN (SELECT id FROM doomed) RETURNING 1)
      SELECT count(*)::int AS n FROM gone`)) as unknown as { n: number }[];
    const n = res[0]?.n ?? 0;
    total += n;
    if (n < batch) return total;
  }
}

/** Removes login sessions that expired or were revoked more than 30 days ago (nothing can use them any more). */
export async function purgeDeadSessions(db: Db, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - 30 * DAY_MS).toISOString();
  const res = (await db.execute(sql`
    WITH gone AS (
      DELETE FROM auth_sessions
      WHERE expires_at < ${cutoff}::timestamptz OR revoked_at < ${cutoff}::timestamptz
      RETURNING 1)
    SELECT count(*)::int AS n FROM gone`)) as unknown as { n: number }[];
  return res[0]?.n ?? 0;
}

export interface JobLogger {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

/** Starts the hourly cleanup (first run one minute after start). Returns a function that stops it. Single server instance only. */
export function startRetentionJob(db: Db, log: JobLogger, intervalMs = 60 * 60 * 1000, firstRunMs = 60_000): () => void {
  const run = async () => {
    try {
      const locations = await purgeOldLocations(db);
      const sessions = await purgeDeadSessions(db);
      if (locations > 0 || sessions > 0) log.info({ locations, sessions }, 'retention cleanup');
    } catch (err) {
      log.error({ err }, 'retention cleanup failed');
    }
  };
  const first = setTimeout(() => void run(), firstRunMs);
  const every = setInterval(() => void run(), intervalMs);
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
