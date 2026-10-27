import { and, eq, gt, isNull, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { authSessions, loginCodes, schools, users, type School, type User } from '../db/schema.js';
import { isWellFormedLoginCode, verifyLoginCode } from '../seed/codes.js';
import { normalizePkPhone } from '../seed/phone.js';
import { getSchoolAccess, roleMayUseApp, type SchoolAccess } from './access.js';
import { AttemptLimiter } from './attempts.js';
import { generateRefreshToken, hashRefreshToken, signAccessToken, verifyAccessToken } from './tokens.js';

/** After this many wrong guesses the code is revoked and the school admin must issue a new one (D-023). */
export const MAX_CODE_ATTEMPTS = 10;
/** Per phone number, counting unknown numbers too. */
export const LOGIN_ATTEMPTS_PER_PHONE = 15;
export const LOGIN_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

export interface AuthConfig {
  jwtSecret: string;
  pepper: string;
  accessTokenMinutes: number;
  refreshTokenDays: number;
  now?: () => Date;
}

export interface AuthContext {
  userId: string;
  role: User['role'];
  /** null only for super_admin */
  schoolId: string | null;
  sessionId: string;
  access: SchoolAccess | null;
}

export interface SessionTokens {
  accessToken: string;
  expiresInSeconds: number;
  refreshToken: string;
}

export interface LoginSuccess extends SessionTokens {
  user: { id: string; name: string; role: User['role'] };
  schoolAccess: SchoolAccess | null; // only filled for school_admin
}

export type Failure = { ok: false; kind: 'invalid' | 'blocked' | 'rate_limited' };
export type Result<T> = ({ ok: true } & T) | Failure;

const INVALID: Failure = { ok: false, kind: 'invalid' };
const BLOCKED: Failure = { ok: false, kind: 'blocked' };
const DUMMY_USER_ID = '00000000-0000-4000-8000-000000000000';

type Row = { user: User; school: School | null };

export class AuthService {
  private readonly limiter = new AttemptLimiter(LOGIN_ATTEMPTS_PER_PHONE, LOGIN_ATTEMPT_WINDOW_MS);
  private readonly now: () => Date;

  constructor(
    private readonly db: Db,
    private readonly cfg: AuthConfig,
  ) {
    this.now = cfg.now ?? (() => new Date());
  }

  private accessFor(row: Row, now: Date): SchoolAccess | null {
    return row.school ? getSchoolAccess(row.school, now) : null;
  }

  private async issue(row: Row, sessionId: string, refreshToken: string, now: Date): Promise<SessionTokens> {
    const accessToken = await signAccessToken(
      this.cfg.jwtSecret,
      { userId: row.user.id, role: row.user.role, sessionId },
      this.cfg.accessTokenMinutes,
      now,
    );
    return { accessToken, expiresInSeconds: this.cfg.accessTokenMinutes * 60, refreshToken };
  }

  /** phone + one-time code -> tokens. Every credential problem gives the same answer, so nothing about who is registered leaks. */
  async login(phoneInput: string, codeInput: string): Promise<Result<{ data: LoginSuccess }>> {
    const now = this.now();
    const phone = normalizePkPhone(phoneInput);
    if (!this.limiter.hit(phone ?? `raw:${phoneInput.slice(0, 32)}`, now)) return { ok: false, kind: 'rate_limited' };

    const found = phone
      ? await this.db
          .select({ user: users, school: schools })
          .from(users)
          .leftJoin(schools, eq(users.schoolId, schools.id))
          .where(eq(users.phone, phone))
          .limit(1)
      : [];
    const row = found[0];
    const wellFormed = isWellFormedLoginCode(codeInput);

    const [code] =
      row && row.user.isActive && wellFormed
        ? await this.db
            .select()
            .from(loginCodes)
            .where(and(eq(loginCodes.userId, row.user.id), isNull(loginCodes.usedAt), isNull(loginCodes.revokedAt)))
            .limit(1)
        : [];

    if (!row || !code || !wellFormed) {
      // Same amount of hashing work whether or not the number exists (timing).
      verifyLoginCode(this.cfg.pepper, DUMMY_USER_ID, wellFormed ? codeInput : 'AAAA-AAAA', '00');
      return INVALID;
    }
    if (code.expiresAt <= now) return INVALID;

    if (!verifyLoginCode(this.cfg.pepper, row.user.id, codeInput, code.codeHash)) {
      const stamp = sql`${now.toISOString()}::timestamptz`;
      await this.db
        .update(loginCodes)
        .set({
          failedAttempts: sql`${loginCodes.failedAttempts} + 1`,
          revokedAt: sql`CASE WHEN ${loginCodes.failedAttempts} + 1 >= ${MAX_CODE_ATTEMPTS} THEN ${stamp} ELSE NULL END`,
        })
        .where(and(eq(loginCodes.id, code.id), isNull(loginCodes.usedAt), isNull(loginCodes.revokedAt)));
      return INVALID;
    }

    // Correct code. A blocked school is reported BEFORE the code is used up, so it still works once the school is active again.
    const access = this.accessFor(row, now);
    if (access && !roleMayUseApp(row.user.role, access)) return BLOCKED;

    const refreshToken = generateRefreshToken();
    const sessionId = await this.db.transaction(async (tx) => {
      const used = await tx
        .update(loginCodes)
        .set({ usedAt: now })
        .where(and(eq(loginCodes.id, code.id), isNull(loginCodes.usedAt), isNull(loginCodes.revokedAt), gt(loginCodes.expiresAt, now)))
        .returning({ id: loginCodes.id });
      if (used.length === 0) return null; // someone else used it a moment ago
      const [session] = await tx
        .insert(authSessions)
        .values({
          userId: row.user.id,
          tokenHash: hashRefreshToken(refreshToken),
          createdAt: now,
          lastUsedAt: now,
          expiresAt: new Date(now.getTime() + this.cfg.refreshTokenDays * 86_400_000),
        })
        .returning({ id: authSessions.id });
      return session!.id;
    });
    if (!sessionId) return INVALID;

    const tokens = await this.issue(row, sessionId, refreshToken, now);
    return {
      ok: true,
      data: {
        ...tokens,
        user: { id: row.user.id, name: row.user.name, role: row.user.role },
        schoolAccess: row.user.role === 'school_admin' ? access : null,
      },
    };
  }

  private async loadSession(where: SQL, now: Date): Promise<(Row & { sessionId: string }) | null> {
    const [r] = await this.db
      .select({ sessionId: authSessions.id, user: users, school: schools })
      .from(authSessions)
      .innerJoin(users, eq(authSessions.userId, users.id))
      .leftJoin(schools, eq(users.schoolId, schools.id))
      .where(and(where, isNull(authSessions.revokedAt), gt(authSessions.expiresAt, now), eq(users.isActive, true)))
      .limit(1);
    return r ?? null;
  }

  /** Trades a refresh token for a new access token. The refresh token stays the same and its life is extended. */
  async refresh(refreshToken: string): Promise<Result<{ data: SessionTokens }>> {
    const now = this.now();
    const hash = hashRefreshToken(refreshToken);
    const row = await this.loadSession(eq(authSessions.tokenHash, hash), now);
    if (!row) return INVALID;
    const access = this.accessFor(row, now);
    if (access && !roleMayUseApp(row.user.role, access)) return BLOCKED;
    await this.db
      .update(authSessions)
      .set({ lastUsedAt: now, expiresAt: new Date(now.getTime() + this.cfg.refreshTokenDays * 86_400_000) })
      .where(eq(authSessions.id, row.sessionId));
    return { ok: true, data: await this.issue(row, row.sessionId, refreshToken, now) };
  }

  /** Always succeeds from the caller's point of view. */
  async logout(refreshToken: string): Promise<void> {
    await this.db
      .update(authSessions)
      .set({ revokedAt: this.now() })
      .where(and(eq(authSessions.tokenHash, hashRefreshToken(refreshToken)), isNull(authSessions.revokedAt)));
  }

  /** Checks the bearer token AND the database on every request, so logout, deactivation and plan expiry take effect at once. */
  async authenticate(accessToken: string): Promise<Result<{ ctx: AuthContext }>> {
    const now = this.now();
    const claims = await verifyAccessToken(this.cfg.jwtSecret, accessToken, now);
    if (!claims) return INVALID;
    const row = await this.loadSession(eq(authSessions.id, claims.sessionId), now);
    if (!row || row.user.id !== claims.userId) return INVALID;
    const access = this.accessFor(row, now);
    if (access && !roleMayUseApp(row.user.role, access)) return BLOCKED;
    return {
      ok: true,
      ctx: { userId: row.user.id, role: row.user.role, schoolId: row.user.schoolId, sessionId: row.sessionId, access },
    };
  }

  /** For long-lived connections (sockets): is this login session still allowed? Same checks as authenticate, without a token. */
  async revalidate(sessionId: string, userId: string): Promise<Result<{ ctx: AuthContext }>> {
    const now = this.now();
    const row = await this.loadSession(eq(authSessions.id, sessionId), now);
    if (!row || row.user.id !== userId) return INVALID;
    const access = this.accessFor(row, now);
    if (access && !roleMayUseApp(row.user.role, access)) return BLOCKED;
    return {
      ok: true,
      ctx: { userId: row.user.id, role: row.user.role, schoolId: row.user.schoolId, sessionId: row.sessionId, access },
    };
  }

  /** For /me */
  async profile(userId: string): Promise<{ user: User; school: School | null } | null> {
    const [r] = await this.db
      .select({ user: users, school: schools })
      .from(users)
      .leftJoin(schools, eq(users.schoolId, schools.id))
      .where(eq(users.id, userId))
      .limit(1);
    return r ?? null;
  }
}
