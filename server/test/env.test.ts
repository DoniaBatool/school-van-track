import { describe, expect, it } from 'vitest';
import { EnvError, loadEnv } from '../src/config/env.js';

describe('loadEnv', () => {
  it('applies safe defaults when nothing is set', () => {
    expect(loadEnv({})).toEqual({
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      PORT: 3000,
      LOG_LEVEL: 'info',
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
