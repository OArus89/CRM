import { enforceRouteAccess, registerApi } from '@motoservice/api';
import { migratedDatabase } from '@motoservice/api/testing';
import Fastify, { type FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_DOWNLOADS_PER_MINUTE, registerAppDownload } from './app-download.ts';
import type { AppRelease } from './app-release.ts';

const URL_PATH = '/app/motoservice.apk';
const apk = Buffer.from('the release APK');
let dir: string;
let release: AppRelease;
let app: FastifyInstance;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'motoservice-app-download-'));
  release = {
    versionName: '1.4.0-canary.7',
    versionCode: 10_400_007,
    sha256: createHash('sha256').update(apk).digest('hex'),
    size: apk.length,
    file: path.join(dir, 'motoservice.apk'),
  };
  await writeFile(release.file, apk);
});

afterEach(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

/** Starts as many downloads as one address may in a minute, all of them served. */
async function useUpTheLimit(remoteAddress: string): Promise<void> {
  for (let i = 0; i < APP_DOWNLOADS_PER_MINUTE; i += 1) {
    const response = await app.inject({ method: 'GET', url: URL_PATH, remoteAddress });
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(apk);
  }
}

describe('registerAppDownload', () => {
  it('limits how many downloads one address starts on the HTTPS origin, with an API error', async () => {
    app = Fastify();
    await registerApi(app, {
      serverVersion: '1.4.0-canary.7',
      latestApp: release,
      database: migratedDatabase(),
    });
    await registerAppDownload(app, URL_PATH, release);

    await useUpTheLimit('192.168.1.20');
    const refused = await app.inject({
      method: 'GET',
      url: URL_PATH,
      remoteAddress: '192.168.1.20',
    });
    const other = await app.inject({ method: 'GET', url: URL_PATH, remoteAddress: '192.168.1.21' });

    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(refused.headers['retry-after']).toBeDefined();
    expect(other.statusCode).toBe(200);
  });

  it('limits the bootstrap copy too, and leaves the other routes alone', async () => {
    app = Fastify();
    enforceRouteAccess(app);
    app.get('/', { config: { access: { public: true } } }, () => 'page');
    await registerAppDownload(app, '/motoservice.apk', release);

    for (let i = 0; i < APP_DOWNLOADS_PER_MINUTE; i += 1) {
      expect((await app.inject({ method: 'GET', url: '/motoservice.apk' })).statusCode).toBe(200);
    }

    expect((await app.inject({ method: 'GET', url: '/motoservice.apk' })).statusCode).toBe(429);
    expect((await app.inject({ method: 'GET', url: '/' })).statusCode).toBe(200);
  });
});
