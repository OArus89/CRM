import { registerApi } from '@motoservice/api';
import { migratedDatabase } from '@motoservice/api/testing';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerWebUi } from './web-ui.ts';

const INDEX_HTML = '<!doctype html><title>test</title><div id="root"></div>';

async function buildApp(webDir: string): Promise<FastifyInstance> {
  const instance = Fastify();
  await registerApi(instance, {
    serverVersion: '1.4.0-canary.7',
    latestApp: null,
    database: migratedDatabase(),
  });
  await registerWebUi(instance, webDir);
  await instance.ready();
  return instance;
}

let root: string;
let app: FastifyInstance;

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'motoservice-web-'));
  const webDir = path.join(root, 'web');
  await mkdir(path.join(webDir, 'assets'), { recursive: true });
  await writeFile(path.join(webDir, 'index.html'), INDEX_HTML);
  await writeFile(path.join(webDir, 'assets', 'index-abc123.js'), 'console.log(1);');
  await writeFile(path.join(webDir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await writeFile(path.join(webDir, '.hidden.txt'), 'secret');
  await writeFile(path.join(root, 'outside.txt'), 'secret');

  app = await buildApp(webDir);
});

afterAll(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe('web client', () => {
  it.each(['/', '/work-orders', '/work-orders/42/edit'])(
    'serves index.html for %s, so client-side routes load',
    async (url) => {
      const response = await app.inject({ method: 'GET', url });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toMatch(/^text\/html/);
      expect(response.headers['cache-control']).toBe('no-cache');
      expect(response.body).toBe(INDEX_HTML);
    },
  );

  it('serves hashed assets as immutable, with the security headers', async () => {
    const response = await app.inject({ method: 'GET', url: '/assets/index-abc123.js' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/javascript/);
    expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(response.headers['content-security-policy']).toContain("default-src 'self'");
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-motoservice-version']).toBeDefined();
  });

  it('serves other files for revalidation', async () => {
    const response = await app.inject({ method: 'GET', url: '/favicon.svg' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=0');
  });

  it.each(['/api/v1/missing', '/api', '/api/'])(
    'never answers %s with the web client',
    async (url) => {
      const response = await app.inject({ method: 'GET', url });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    },
  );

  it('answers a missing file with 404', async () => {
    const response = await app.inject({ method: 'GET', url: '/assets/missing.js' });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it.each([
    '/.hidden.txt',
    '/..%2Foutside.txt',
    '/assets/..%2F..%2Foutside.txt',
    '/assets%2F..%2F..%2Foutside.txt',
    '/assets/..%5C..%5Coutside.txt',
  ])('never serves %s', async (url) => {
    const response = await app.inject({ method: 'GET', url });

    expect([403, 404]).toContain(response.statusCode);
    expect(response.body).not.toContain('secret');
  });
});

describe('web client not built', () => {
  it('serves only the API', async () => {
    const bare = await buildApp(path.join(root, 'no-such-dir'));
    try {
      expect((await bare.inject({ method: 'GET', url: '/' })).statusCode).toBe(404);
      expect((await bare.inject({ method: 'GET', url: '/api/v1/meta' })).statusCode).toBe(200);
    } finally {
      await bare.close();
    }
  });
});
