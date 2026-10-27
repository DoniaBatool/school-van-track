import { sql } from 'drizzle-orm';
import type { Db } from './client.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Runs `fn` inside a transaction that is restricted to ONE school (DECISIONS D-020):
 * the role is switched to van_track_app and app.school_id is set, so Row Level Security hides every other school's rows.
 * The schoolId must always come from the verified login (AuthContext), never from the request body.
 */
export async function withSchool<T>(db: Db, schoolId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL ROLE van_track_app`);
    await tx.execute(sql`SELECT set_config('app.school_id', ${schoolId}, true)`);
    return fn(tx);
  });
}
