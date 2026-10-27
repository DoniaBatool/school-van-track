/**
 * Environment configuration.
 * Values come from process.env (loaded from .env by Node's --env-file flag).
 * Invalid values stop the server at startup instead of failing later.
 */

const NODE_ENVS = ['development', 'test', 'production'] as const;
const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

export type NodeEnv = (typeof NODE_ENVS)[number];
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface Env {
  NODE_ENV: NodeEnv;
  HOST: string;
  PORT: number;
  LOG_LEVEL: LogLevel;
  /** true behind a hosting proxy (Railway), so the real client IP is used for rate limits. */
  TRUST_PROXY: boolean;
  DATABASE_URL?: string;
  /** Redis for the latest van position. Optional in development (memory is used), required in production. */
  REDIS_URL?: string;
  JWT_SECRET?: string;
  LOGIN_CODE_PEPPER?: string;
  ACCESS_TOKEN_MINUTES: number;
  REFRESH_TOKEN_DAYS: number;
}

/** Secrets and settings the running API cannot work without. */
export interface ServerEnv extends Env {
  DATABASE_URL: string;
  JWT_SECRET: string;
  LOGIN_CODE_PEPPER: string;
}

export class EnvError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment configuration:\n- ${issues.join('\n- ')}`);
    this.name = 'EnvError';
  }
}

type Source = Record<string, string | undefined>;

/** Returns the trimmed value, or undefined when missing or blank. */
function read(source: Source, key: string): string | undefined {
  const value = source[key]?.trim();
  return value ? value : undefined;
}

function oneOf<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  fallback: T,
  key: string,
  issues: string[],
): T {
  if (value === undefined) return fallback;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  issues.push(`${key} must be one of: ${allowed.join(', ')} (got "${value}")`);
  return fallback;
}

function port(value: string | undefined, fallback: number, issues: string[]): number {
  if (value === undefined) return fallback;
  if (/^\d+$/.test(value)) {
    const n = Number(value);
    if (n >= 1 && n <= 65535) return n;
  }
  issues.push(`PORT must be an integer between 1 and 65535 (got "${value}")`);
  return fallback;
}

function bool(value: string | undefined, key: string, issues: string[]): boolean {
  if (value === undefined) return false;
  if (value === 'true') return true;
  if (value === 'false') return false;
  issues.push(`${key} must be "true" or "false" (got "${value}")`);
  return false;
}

function intInRange(value: string | undefined, fallback: number, min: number, max: number, key: string, issues: string[]): number {
  if (value === undefined) return fallback;
  if (/^\d+$/.test(value)) {
    const n = Number(value);
    if (n >= min && n <= max) return n;
  }
  issues.push(`${key} must be an integer between ${min} and ${max} (got "${value}")`);
  return fallback;
}

function secret(value: string | undefined, key: string, issues: string[]): string | undefined {
  if (value !== undefined && value.length < 32) issues.push(`${key} must be at least 32 characters`);
  return value;
}

export function loadEnv(source: Source = process.env): Env {
  const issues: string[] = [];
  const env: Env = {
    NODE_ENV: oneOf(read(source, 'NODE_ENV'), NODE_ENVS, 'development', 'NODE_ENV', issues),
    HOST: read(source, 'HOST') ?? '0.0.0.0',
    PORT: port(read(source, 'PORT'), 3000, issues),
    LOG_LEVEL: oneOf(read(source, 'LOG_LEVEL'), LOG_LEVELS, 'info', 'LOG_LEVEL', issues),
    TRUST_PROXY: bool(read(source, 'TRUST_PROXY'), 'TRUST_PROXY', issues),
    DATABASE_URL: read(source, 'DATABASE_URL'),
    REDIS_URL: read(source, 'REDIS_URL'),
    JWT_SECRET: secret(read(source, 'JWT_SECRET'), 'JWT_SECRET', issues),
    LOGIN_CODE_PEPPER: secret(read(source, 'LOGIN_CODE_PEPPER'), 'LOGIN_CODE_PEPPER', issues),
    ACCESS_TOKEN_MINUTES: intInRange(read(source, 'ACCESS_TOKEN_MINUTES'), 15, 1, 1440, 'ACCESS_TOKEN_MINUTES', issues),
    REFRESH_TOKEN_DAYS: intInRange(read(source, 'REFRESH_TOKEN_DAYS'), 60, 1, 365, 'REFRESH_TOKEN_DAYS', issues),
  };
  if (issues.length > 0) throw new EnvError(issues);
  return env;
}

/** Used by server.ts: the API refuses to start without its database URL and secrets. */
export function requireServerEnv(env: Env): ServerEnv {
  const missing = (['DATABASE_URL', 'JWT_SECRET', 'LOGIN_CODE_PEPPER'] as const).filter((k) => !env[k]);
  if (env.NODE_ENV === 'production' && !env.REDIS_URL) missing.push('REDIS_URL' as never);
  if (missing.length > 0) throw new EnvError(missing.map((k) => `${k} is required to run the server`));
  return env as ServerEnv;
}
