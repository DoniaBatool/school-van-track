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

export function loadEnv(source: Source = process.env): Env {
  const issues: string[] = [];
  const env: Env = {
    NODE_ENV: oneOf(read(source, 'NODE_ENV'), NODE_ENVS, 'development', 'NODE_ENV', issues),
    HOST: read(source, 'HOST') ?? '0.0.0.0',
    PORT: port(read(source, 'PORT'), 3000, issues),
    LOG_LEVEL: oneOf(read(source, 'LOG_LEVEL'), LOG_LEVELS, 'info', 'LOG_LEVEL', issues),
  };
  if (issues.length > 0) throw new EnvError(issues);
  return env;
}
