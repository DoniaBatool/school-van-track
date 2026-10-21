import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';

let app: FastifyInstance | undefined;

function makeApp(nodeEnv: 'test' | 'production' = 'test') {
  app = buildApp({ env: loadEnv({ NODE_ENV: nodeEnv, LOG_LEVEL: 'silent' }) });
  return app;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('GET /health', () => {
  it('returns 200 with status ok', async () => {
    const res = await makeApp().inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    const body = res.json();
    expect(body.status).toBe('ok');
    expect(typeof body.uptimeSeconds).toBe('number');
    expect(body.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });

  it('exposes only status and uptime (no env or version details)', async () => {
    const res = await makeApp().inject({ method: 'GET', url: '/health' });
    expect(Object.keys(res.json()).sort()).toEqual(['status', 'uptimeSeconds']);
  });

  it('returns 404 for POST /health', async () => {
    const res = await makeApp().inject({ method: 'POST', url: '/health', payload: {} });
    expect(res.statusCode).toBe(404);
  });
});

describe('error handling', () => {
  it('returns JSON 404 for unknown routes', async () => {
    const res = await makeApp().inject({ method: 'GET', url: '/does-not-exist' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ statusCode: 404, error: 'Not Found' });
  });

  it('hides internal error details on 500', async () => {
    const a = makeApp('production');
    a.get('/boom', async () => {
      throw new Error('db password is hunter2');
    });
    const res = await a.inject({ method: 'GET', url: '/boom' });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('hunter2');
    expect(res.json()).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Something went wrong',
    });
  });

  it('keeps validation messages on 400', async () => {
    const a = makeApp();
    a.post(
      '/echo',
      {
        schema: {
          body: {
            type: 'object',
            required: ['name'],
            properties: { name: { type: 'string', minLength: 1 } },
          },
        },
      },
      async (req) => req.body,
    );
    const res = await a.inject({ method: 'POST', url: '/echo', payload: {} });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/name/);
    expect(res.json().error).toBe('Bad Request');
  });

  it('rejects request bodies over the size limit with 413', async () => {
    const a = makeApp();
    a.post('/echo', async () => ({ ok: true }));
    const res = await a.inject({
      method: 'POST',
      url: '/echo',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ data: 'x'.repeat(70 * 1024) }),
    });
    expect(res.statusCode).toBe(413);
  });
});

describe('server listen', () => {
  it('serves /health over real HTTP on an ephemeral port', async () => {
    const a = makeApp();
    await a.listen({ host: '127.0.0.1', port: 0 });
    const address = a.server.address();
    if (!address || typeof address === 'string') throw new Error('no address');
    const res = await fetch(`http://127.0.0.1:${address.port}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe('ok');
  });
});
