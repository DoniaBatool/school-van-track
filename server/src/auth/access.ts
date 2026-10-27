import type { School } from '../db/schema.js';

/**
 * Plan / trial state of a school (DECISIONS D-018, D-019).
 *  - trial   : inside the free trial
 *  - grace   : trial over, still inside grace_days (everything keeps working, only the school admin sees a warning)
 *  - active  : paid plan
 *  - blocked : tracking is switched off (trial + grace over, plan suspended, or school deactivated)
 */
export type AccessState = 'trial' | 'grace' | 'active' | 'blocked';
export type BlockedReason = 'inactive' | 'suspended' | 'expired';

export interface SchoolAccess {
  state: AccessState;
  reason?: BlockedReason;
  trialEndsAt: Date;
  graceEndsAt: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function getSchoolAccess(
  school: Pick<School, 'isActive' | 'planStatus' | 'trialEndsAt' | 'graceDays'>,
  now: Date,
): SchoolAccess {
  const graceEndsAt = new Date(school.trialEndsAt.getTime() + school.graceDays * DAY_MS);
  const base = { trialEndsAt: school.trialEndsAt, graceEndsAt };
  if (!school.isActive) return { ...base, state: 'blocked', reason: 'inactive' };
  if (school.planStatus === 'suspended') return { ...base, state: 'blocked', reason: 'suspended' };
  if (school.planStatus === 'active') return { ...base, state: 'active' };
  if (now <= school.trialEndsAt) return { ...base, state: 'trial' };
  if (now <= graceEndsAt) return { ...base, state: 'grace' };
  return { ...base, state: 'blocked', reason: 'expired' };
}

/**
 * Parents and drivers are blocked whenever the school is blocked.
 * A school admin may still sign in after an expired trial (to see the expiry message),
 * but not when the school itself is deactivated.
 */
export function roleMayUseApp(role: string, access: SchoolAccess): boolean {
  if (access.state !== 'blocked') return true;
  return role === 'school_admin' && access.reason !== 'inactive';
}
