import { describe, expect, it } from 'vitest';
import { EnvError, loadEnv, requireServerEnv } from '../src/config/env.js';

describe('loadEnv', () => {
  it('applies safe defaults when nothing is set', () => {
    expect(loadEnv({})).toEqual({
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      PORT: 3000,
      LOG_LEVEL: 'info',
      TRUST_PROXY: false,
      ACCESS_TOKEN_MINUTES: 15,
      REFRESH_TOKEN_DAYS: 60,
    });
  });

  it('reads valid values', () => {
    const env = loadEnv({
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: '8080',
      LOG_LEVEL: 'warn',
    });
    expect(env).toEqual({
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: 8080,
      LOG_LEVEL: 'warn',
      TRUST_PROXY: false,
      ACCESS_TOKEN_MINUTES: 15,
      REFRESH_TOKEN_DAYS: 60,
    });
  });

  it('treats empty strings as unset', () => {
    expect(loadEnv({ PORT: '', HOST: '  ' }).PORT).toBe(3000);
    expect(loadEnv({ HOST: '  ' }).HOST).toBe('0.0.0.0');
  });

  it.each(['abc', '3000abc', '0', '-1', '65536', '3.5'])('rejects invalid PORT %s', (port) => {
    expect(() => loadEnv({ PORT: port })).toThrow(EnvError);
  });

  it('accepts boundary ports 1 and 65535', () => {
    expect(loadEnv({ PORT: '1' }).PORT).toBe(1);
    expect(loadEnv({ PORT: '65535' }).PORT).toBe(65535);
  });

  it('rejects unknown NODE_ENV', () => {
    expect(() => loadEnv({ NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });

  it('rejects unknown LOG_LEVEL', () => {
    expect(() => loadEnv({ LOG_LEVEL: 'verbose' })).toThrow(/LOG_LEVEL/);
  });

  it('reports every invalid variable in one error', () => {
    try {
      loadEnv({ PORT: 'x', NODE_ENV: 'y' });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(EnvError);
      expect((err as EnvError).issues).toHaveLength(2);
    }
  });
});

describe('loadEnv: auth settings', () => {
  const secret = 'x'.repeat(32);

  it('reads secrets and token lifetimes', () => {
    const env = loadEnv({ JWT_SECRET: secret, LOGIN_CODE_PEPPER: secret, DATABASE_URL: 'postgres://x', ACCESS_TOKEN_MINUTES: '5', REFRESH_TOKEN_DAYS: '30', TRUST_PROXY: 'true' });
    expect(env).toMatchObject({ JWT_SECRET: secret, ACCESS_TOKEN_MINUTES: 5, REFRESH_TOKEN_DAYS: 30, TRUST_PROXY: true });
  });

  it('rejects short secrets', () => {
    expect(() => loadEnv({ JWT_SECRET: 'short' })).toThrow(/JWT_SECRET must be at least 32/);
    expect(() => loadEnv({ LOGIN_CODE_PEPPER: 'short' })).toThrow(/LOGIN_CODE_PEPPER must be at least 32/);
  });

  it.each([['ACCESS_TOKEN_MINUTES', '0'], ['ACCESS_TOKEN_MINUTES', '1441'], ['REFRESH_TOKEN_DAYS', '0'], ['REFRESH_TOKEN_DAYS', '366'], ['REFRESH_TOKEN_DAYS', 'abc'], ['TRUST_PROXY', 'yes']])(
    'rejects %s=%s',
    (key, value) => {
      expect(() => loadEnv({ [key]: value })).toThrow(EnvError);
    },
  );

  it('requireServerEnv lists everything that is missing', () => {
    expect(() => requireServerEnv(loadEnv({}))).toThrow(/DATABASE_URL[\s\S]*JWT_SECRET[\s\S]*LOGIN_CODE_PEPPER/);
  });

  it('requireServerEnv passes when all three are set', () => {
    const env = requireServerEnv(loadEnv({ JWT_SECRET: secret, LOGIN_CODE_PEPPER: secret, DATABASE_URL: 'postgres://x' }));
    expect(env.DATABASE_URL).toBe('postgres://x');
  });
});

describe('requireServerEnv: Redis', () => {
  const secret = 'x'.repeat(32);
  const base = { JWT_SECRET: secret, LOGIN_CODE_PEPPER: secret, DATABASE_URL: 'postgres://x' };
  it('REDIS_URL is optional in development and required in production', () => {
    expect(() => requireServerEnv(loadEnv(base))).not.toThrow();
    expect(() => requireServerEnv(loadEnv({ ...base, NODE_ENV: 'production' }))).toThrow(/REDIS_URL/);
    expect(requireServerEnv(loadEnv({ ...base, NODE_ENV: 'production', REDIS_URL: 'redis://x' })).REDIS_URL).toBe('redis://x');
  });
});
