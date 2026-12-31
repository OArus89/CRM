// Safe mode (architecture §15): a server that found its database damaged serves an empty one in its
// place, so every route but those that restore a backup must say so, rather than answer from it.
import { errorResponse } from '@motoservice/contracts';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { registerApi } from './app.ts';
import type { BackupService } from './options.ts';
import {
  buildFreshTestApi,
  migratedDatabase,
  TEST_APP,
  TEST_SERVER_VERSION,
  TEST_SETUP_CODE,
} from './testing.ts';

const backups: BackupService = {
  list: () => Promise.resolve([]),
  status: () => ({ lastFailure: null, retryAt: null, lastRestore: null }),
  schedule: { dailyHour: 3, keptDaily: 14, keptWeekly: 8 },
  create: () => Promise.resolve({ kind: 'stopped' }),
  fileOf: () => Promise.resolve(undefined),
  requestRestore: () => Promise.resolve({ kind: 'not-found' }),
  receive: () => Promise.resolve({ kind: 'damaged' }),
  restart: () => undefined,
};

const api = await buildFreshTestApi({ safeMode: true, backups: () => backups });
afterAll(() => api.app.close());

/** What safe mode serves: meta, and what restores a backup. */
const SERVED = new Set([
  'GET /api/v1/meta',
  'GET /api/v1/setup',
  'GET /api/v1/setup/backups',
  'POST /api/v1/setup/restore',
  'POST /api/v1/setup/backups',
]);

/** How a route safe mode serves is asked, and what it answers the stub's empty folder. */
const ASKED: Record<
  string,
  { payload?: Record<string, unknown> | Buffer; headers?: Record<string, string>; status: number }
> = {
  'GET /api/v1/meta': { status: 200 },
  'GET /api/v1/setup': { status: 200 },
  'GET /api/v1/setup/backups': { status: 200 },
  // The stub keeps no backups, so a restore finds none.
  'POST /api/v1/setup/restore': {
    payload: {
      code: TEST_SETUP_CODE,
      backup: 'motoservice-2026-12-30T00-00-00.000Z.tar.gz',
      device: { name: 'Office PC' },
    },
    status: 404,
  },
  // The stub finds any upload damaged.
  'POST /api/v1/setup/backups': {
    payload: Buffer.from('not a backup'),
    headers: { 'content-type': 'application/gzip', 'x-motoservice-setup-code': TEST_SETUP_CODE },
    status: 422,
  },
};

const apiRoutes = api.routes
  .filter((route) => route.url.startsWith('/api/v1/') && route.method !== 'HEAD')
  .map((route) => ({
    ...route,
    label: `${route.method} ${route.url}`,
    path: route.url.replace(/:\w+/g, 'x'),
  }));

describe('safe mode', () => {
  it('covers the routes', () => {
    expect(apiRoutes.map((route) => route.label)).toEqual(expect.arrayContaining([...SERVED]));
    expect(apiRoutes.length).toBeGreaterThan(SERVED.size);
  });

  describe.each(apiRoutes.filter((route) => !SERVED.has(route.label)))('$label', (route) => {
    it('answers SAFE_MODE, before any access check', async () => {
      const response = await api.app.inject({
        method: route.method as 'GET',
        url: route.path,
        // A device's credentials change nothing: the empty database knows none.
        headers: { 'x-motoservice-device': 'credential', 'x-motoservice-session': 'token' },
        ...(route.method !== 'GET' && { payload: {} }),
      });

      expect(response.statusCode).toBe(503);
      expect(errorResponse.parse(response.json()).error.code).toBe('SAFE_MODE');
    });
  });

  it.each([...SERVED])('serves %s', async (label) => {
    const [method = '', url = ''] = label.split(' ');
    const asked = ASKED[label];
    const response = await api.app.inject({
      method: method as 'GET',
      url,
      ...(asked?.payload !== undefined && { payload: asked.payload }),
      ...(asked?.headers !== undefined && { headers: asked.headers }),
    });

    expect(response.statusCode).toBe(asked?.status);
  });

  it('leaves alone what is not the API, such as the web client', async () => {
    const app = Fastify();
    const db = migratedDatabase();
    await registerApi(app, {
      serverVersion: TEST_SERVER_VERSION,
      latestApp: TEST_APP,
      database: db,
      safeMode: true,
    });
    app.get('/index.html', { config: { access: { public: true } } }, () => 'the web client');
    await app.ready();
    try {
      const page = await app.inject({ method: 'GET', url: '/index.html' });
      const unknown = await app.inject({ method: 'GET', url: '/api/v1/nothing-here' });

      expect([page.statusCode, page.body]).toEqual([200, 'the web client']);
      expect(unknown.statusCode).toBe(404);
    } finally {
      await app.close();
      db.close();
    }
  });
});
