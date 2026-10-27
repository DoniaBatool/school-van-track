import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

const ISSUER = 'asap-van-track';
const AUDIENCE = 'asap-van-track-app';

export interface AccessClaims {
  userId: string;
  role: string;
  sessionId: string;
}

function key(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

/** Short-lived signed access token (HS256). The school is NOT put in the token: it is always read from the database. */
export async function signAccessToken(
  secret: string,
  claims: AccessClaims,
  lifetimeMinutes: number,
  now: Date,
): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000);
  return new SignJWT({ role: claims.role, sid: claims.sessionId })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(iat)
    .setExpirationTime(iat + lifetimeMinutes * 60)
    .sign(key(secret));
}

/** Returns the claims, or null for anything wrong (bad signature, expired, wrong algorithm, malformed). */
export async function verifyAccessToken(secret: string, token: string, now: Date): Promise<AccessClaims | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: AUDIENCE,
      currentDate: now,
    });
    if (typeof payload.sub !== 'string' || typeof payload.role !== 'string' || typeof payload.sid !== 'string') return null;
    return { userId: payload.sub, role: payload.role, sessionId: payload.sid };
  } catch {
    return null;
  }
}

/** 256-bit random opaque token. Only its hash is stored. */
export function generateRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
