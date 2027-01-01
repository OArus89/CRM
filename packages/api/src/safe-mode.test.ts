// Safe mode (architecture §15): a server that found its database damaged serves an empty one in its
// place, which holds only the owner admin with the default password, so every route but meta, the
// setup's state and its list of backups, and, to a browser, signing in and what restores a backup
// must say so, rather than answer from it.
import { errorResponse } from '@motoservice/contracts';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { registerApi } from './app.ts';
import type { BackupService } from './options.ts';
import {
  buildFreshTestApi,
  migratedDatabase,
  signedInAsDefaultOwner,
  TEST_APP,
  TEST_SERVER_VERSION,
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
/** A browser signed in as admin on the empty database, as the owner does to restore a backup. */
const cookie = await signedInAsDefaultOwner(api);

/** What safe mode serves to everyone: meta, whether the server waits for its setup, and its backups. */
const SERVED_TO_ALL = new Set([
  'GET /api/v1/meta',
  'GET /api/v1/setup',
  'GET /api/v1/setup/backups',
]);

/** What it serves to a browser alone: signing in, and what restores a backup. */
const SERVED_TO_BROWSERS = new Set([
  'POST /api/v1/auth/sign-in',
  'GET /api/v1/auth/session',
  'POST /api/v1/auth/sign-out',
  'POST /api/v1/setup/restore',
  'POST /api/v1/setup/backups',
]);

const SERVED = new Set([...SERVED_TO_ALL, ...SERVED_TO_BROWSERS]);

/** How a route safe mode serves is asked, and what it answers the stub's empty folder. */
const ASKED: Record<
  string,
  { payload?: Record<string, unknown> | Buffer; headers?: Record<string, string>; status: number }
> = {
  'GET /api/v1/meta': { status: 200 },
  'GET /api/v1/setup': { status: 200 },
  // A wrong password, so that it keeps the session the others use.
  'POST /api/v1/auth/sign-in': { payload: { login: 'admin', password: 'wrong' }, status: 401 },
  'GET /api/v1/auth/session': { headers: { cookie }, status: 200 },
  // Last of them: it ends the session.
  'POST /api/v1/auth/sign-out': { headers: { cookie }, status: 204 },
  'GET /api/v1/setup/backups': { headers: { cookie }, status: 200 },
  // The stub keeps no backups, so a restore finds none.
  'POST /api/v1/setup/restore': {
    payload: { backup: 'motoservice-2026-12-30T00-00-00.000Z.tar.gz' },
    headers: { cookie },
    status: 404,
  },
  // The stub finds any upload damaged.
  'POST /api/v1/setup/backups': {
    payload: Buffer.from('not a backup'),
    headers: { 'content-type': 'application/gzip', cookie },
    status: 422,
  },
};

/** The order they are asked in: signing out ends the session the others use. */
const ASKED_IN_ORDER = [...SERVED].sort(
  (a, b) => Number(a.endsWith('sign-out')) - Number(b.endsWith('sign-out')),
);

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
    expect(Object.keys(ASKED).sort()).toEqual([...SERVED].sort());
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

  // The app's credentials are in headers: a phone would read an answer from the empty database,
  // such as DEVICE_NOT_PAIRED, as its pairing revoked. Either header makes a request the app's.
  const APP_HEADERS = {
    both: { 'x-motoservice-device': 'credential', 'x-motoservice-session': 'token' },
    device: { 'x-motoservice-device': 'credential' },
    session: { 'x-motoservice-session': 'token' },
  };
  it.each(
    [...SERVED_TO_BROWSERS].flatMap((label) =>
      Object.entries(APP_HEADERS).map(([sent, headers]) => ({ label, sent, headers })),
    ),
  )(
    'answers SAFE_MODE to the app for $label, with the $sent header',
    async ({ label, headers }) => {
      const [method = '', url = ''] = label.split(' ');
      const response = await api.app.inject({
        method: method as 'GET',
        url,
        headers,
        ...(method !== 'GET' && { payload: {} }),
      });

      expect(response.statusCode).toBe(503);
      expect(errorResponse.parse(response.json()).error.code).toBe('SAFE_MODE');
    },
  );

  it.each(ASKED_IN_ORDER)('serves %s', async (label) => {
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
