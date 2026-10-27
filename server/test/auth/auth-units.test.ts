import { describe, expect, it } from 'vitest';
import { getSchoolAccess, roleMayUseApp } from '../../src/auth/access.js';
import { AttemptLimiter } from '../../src/auth/attempts.js';
import { generateRefreshToken, hashRefreshToken, signAccessToken, verifyAccessToken } from '../../src/auth/tokens.js';

const SECRET = 's'.repeat(40);
const DAY = 86_400_000;
const trialEnds = new Date('2027-01-31T00:00:00Z');
const school = (over: Partial<Parameters<typeof getSchoolAccess>[0]> = {}) => ({
  isActive: true,
  planStatus: 'trial' as const,
  trialEndsAt: trialEnds,
  graceDays: 7,
  ...over,
});

describe('getSchoolAccess', () => {
  it('is trial up to and including the trial end', () => {
    expect(getSchoolAccess(school(), new Date(trialEnds.getTime() - DAY)).state).toBe('trial');
    expect(getSchoolAccess(school(), trialEnds).state).toBe('trial');
  });
  it('is grace for grace_days after the trial', () => {
    expect(getSchoolAccess(school(), new Date(trialEnds.getTime() + 1)).state).toBe('grace');
    expect(getSchoolAccess(school(), new Date(trialEnds.getTime() + 7 * DAY)).state).toBe('grace');
  });
  it('is blocked (expired) after the grace period', () => {
    const a = getSchoolAccess(school(), new Date(trialEnds.getTime() + 7 * DAY + 1));
    expect(a).toMatchObject({ state: 'blocked', reason: 'expired' });
  });
  it('grace_days = 0 blocks right after the trial', () => {
    expect(getSchoolAccess(school({ graceDays: 0 }), new Date(trialEnds.getTime() + 1)).state).toBe('blocked');
  });
  it('a paid plan stays active even long after the trial date', () => {
    expect(getSchoolAccess(school({ planStatus: 'active' }), new Date('2030-01-01')).state).toBe('active');
  });
  it('suspended and inactive schools are always blocked', () => {
    expect(getSchoolAccess(school({ planStatus: 'suspended' }), new Date('2027-01-01'))).toMatchObject({ state: 'blocked', reason: 'suspended' });
    expect(getSchoolAccess(school({ isActive: false, planStatus: 'active' }), new Date('2027-01-01'))).toMatchObject({ state: 'blocked', reason: 'inactive' });
  });
  it('reports the dates', () => {
    const a = getSchoolAccess(school(), new Date('2027-01-01'));
    expect(a.trialEndsAt).toEqual(trialEnds);
    expect(a.graceEndsAt).toEqual(new Date(trialEnds.getTime() + 7 * DAY));
  });
});

describe('roleMayUseApp', () => {
  const now = new Date(trialEnds.getTime() + 30 * DAY);
  it('parents and drivers are blocked when the school is blocked', () => {
    const a = getSchoolAccess(school(), now);
    expect(roleMayUseApp('parent', a)).toBe(false);
    expect(roleMayUseApp('driver', a)).toBe(false);
  });
  it('the school admin may still sign in after expiry or suspension, but not when the school is inactive', () => {
    expect(roleMayUseApp('school_admin', getSchoolAccess(school(), now))).toBe(true);
    expect(roleMayUseApp('school_admin', getSchoolAccess(school({ planStatus: 'suspended' }), now))).toBe(true);
    expect(roleMayUseApp('school_admin', getSchoolAccess(school({ isActive: false }), now))).toBe(false);
  });
  it('everyone may use the app while trial, grace or active', () => {
    for (const s of [school(), school({ planStatus: 'active' })]) {
      expect(roleMayUseApp('parent', getSchoolAccess(s, new Date('2027-01-01')))).toBe(true);
    }
    expect(roleMayUseApp('driver', getSchoolAccess(school(), new Date(trialEnds.getTime() + DAY)))).toBe(true);
  });
});

describe('access tokens', () => {
  const now = new Date('2026-11-01T10:00:00Z');
  const claims = { userId: '11111111-1111-4111-8111-111111111111', role: 'parent', sessionId: '22222222-2222-4222-8222-222222222222' };

  it('round-trips the claims', async () => {
    const t = await signAccessToken(SECRET, claims, 15, now);
    expect(await verifyAccessToken(SECRET, t, now)).toEqual(claims);
  });
  it('expires after the lifetime', async () => {
    const t = await signAccessToken(SECRET, claims, 15, now);
    expect(await verifyAccessToken(SECRET, t, new Date(now.getTime() + 14 * 60_000))).not.toBeNull();
    expect(await verifyAccessToken(SECRET, t, new Date(now.getTime() + 16 * 60_000))).toBeNull();
  });
  it('rejects a different secret, garbage, and a tampered payload', async () => {
    const t = await signAccessToken(SECRET, claims, 15, now);
    expect(await verifyAccessToken('o'.repeat(40), t, now)).toBeNull();
    expect(await verifyAccessToken(SECRET, 'not.a.jwt', now)).toBeNull();
    const [h, , sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ sub: claims.userId, role: 'super_admin', sid: claims.sessionId })).toString('base64url');
    expect(await verifyAccessToken(SECRET, `${h}.${forged}.${sig}`, now)).toBeNull();
  });
  it('rejects an unsigned (alg none) token', async () => {
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const iat = Math.floor(now.getTime() / 1000);
    const none = `${enc({ alg: 'none', typ: 'JWT' })}.${enc({ sub: claims.userId, role: 'super_admin', sid: claims.sessionId, iss: 'asap-van-track', aud: 'asap-van-track-app', iat, exp: iat + 600 })}.`;
    expect(await verifyAccessToken(SECRET, none, now)).toBeNull();
  });
  it('does not put the school or phone number in the token', async () => {
    const t = await signAccessToken(SECRET, claims, 15, now);
    const payload = JSON.parse(Buffer.from(t.split('.')[1]!, 'base64url').toString());
    expect(Object.keys(payload).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'role', 'sid', 'sub']);
  });
});

describe('refresh tokens', () => {
  it('are random, long, and hashed with SHA-256', () => {
    const a = generateRefreshToken();
    expect(a).not.toBe(generateRefreshToken());
    expect(a.length).toBeGreaterThanOrEqual(43);
    expect(hashRefreshToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRefreshToken(a)).not.toContain(a);
    expect(hashRefreshToken(a)).toBe(hashRefreshToken(a));
  });
});

describe('AttemptLimiter', () => {
  const t0 = new Date('2026-11-01T10:00:00Z');
  it('allows up to max in the window, then refuses', () => {
    const l = new AttemptLimiter(3, 60_000);
    expect([l.hit('a', t0), l.hit('a', t0), l.hit('a', t0), l.hit('a', t0)]).toEqual([true, true, true, false]);
  });
  it('keys are independent', () => {
    const l = new AttemptLimiter(1, 60_000);
    expect(l.hit('a', t0)).toBe(true);
    expect(l.hit('b', t0)).toBe(true);
    expect(l.hit('a', t0)).toBe(false);
  });
  it('lets the key back in after the window', () => {
    const l = new AttemptLimiter(1, 60_000);
    l.hit('a', t0);
    expect(l.hit('a', new Date(t0.getTime() + 61_000))).toBe(true);
  });
  it('does not grow without limit', () => {
    const l = new AttemptLimiter(1, 1000, 5);
    for (let i = 0; i < 50; i += 1) l.hit(`k${i}`, new Date(t0.getTime() + i * 2000));
    expect((l as unknown as { hits: Map<string, unknown> }).hits.size).toBeLessThanOrEqual(6);
  });
});
