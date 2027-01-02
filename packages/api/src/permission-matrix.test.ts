// The permission matrix (CLAUDE.md, Testing): every route of the API against every role preset,
// and against callers who are not signed in. It stands in for the spec's RLS tests (§15).
import { errorResponse } from '@motoservice/contracts';
import { ormOf, schema } from '@motoservice/db';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { isRouteAccess, type RouteRecord } from './platform/access.ts';
import {
  PRESETS,
  presetPermissions,
  withImpliedPermissions,
  type Preset,
} from '@motoservice/domain';
import {
  addDevice,
  addUser,
  buildTestApi,
  credentialHeaders,
  openSession,
  signedInAs,
} from './testing.ts';
import { DEFAULT_AUTH_SETTINGS } from './platform/auth/caller.ts';

const api = await buildTestApi();
const { app, routes } = api;
afterAll(() => app.close());

/** The API's own routes, with any path parameter filled in. */
const apiRoutes = routes
  .filter((route) => route.url.startsWith('/api/v1/') && route.method !== 'HEAD')
  .map((route) => ({ ...route, path: route.url.replace(/:\w+/g, 'x') }));

function label(route: RouteRecord): string {
  return `${route.method} ${route.url}`;
}

function request(route: (typeof apiRoutes)[number], headers: Record<string, string>) {
  return app.inject({
    method: route.method as 'GET',
    url: route.path,
    headers,
    // Anything will do: the access check runs before the body is validated.
    ...(route.method !== 'GET' && { payload: {} }),
  });
}

function code(response: { json: () => unknown }): string {
  return errorResponse.parse(response.json()).error.code;
}

/** What a caller should get: through to the handler, or turned away with this status and code. */
function expected(route: RouteRecord, preset: Preset): 'through' | 403 {
  const { access } = route;
  if (!isRouteAccess(access)) throw new Error(`${label(route)} declares no access`);
  if (!('requires' in access)) return 'through';
  // With the codes they imply: finance reads work orders through work_orders.read_all.
  const held: ReadonlySet<string> = withImpliedPermissions(presetPermissions(preset));
  return access.requires.every((permission) => held.has(permission)) ? 'through' : 403;
}

describe('permission matrix', () => {
  it('covers the routes', () => {
    expect(apiRoutes.length).toBeGreaterThanOrEqual(5);
  });

  describe.each(apiRoutes)('$method $url', (route) => {
    const { access } = route;
    const isPublic = isRouteAccess(access) && 'public' in access;

    it.skipIf(isPublic)('turns away a device that is not paired', async () => {
      const response = await request(route, {});

      expect(response.statusCode).toBe(401);
      expect(code(response)).toBe('DEVICE_NOT_PAIRED');
    });

    it.skipIf(isPublic)('turns away a paired device with no one signed in', async () => {
      const response = await request(route, credentialHeaders(addDevice(api.db, api.workshopId)));

      expect(response.statusCode).toBe(401);
      expect(code(response)).toBe('UNAUTHENTICATED');
    });

    it.skipIf(isPublic)(
      'turns away a revoked device, an ended or expired session and a deactivated user',
      async () => {
        const orm = ormOf(api.db);
        const { workshopId } = api;
        const owner = (login: string) => addUser(api.db, workshopId, { login, presets: ['owner'] });
        const session = (userId: string, at = api.clock.now) => {
          const device = addDevice(api.db, workshopId);
          const token = openSession(api.db, { workshopId, userId, deviceId: device.id, at });
          return { device, headers: credentialHeaders(device, token) };
        };
        const name = label(route);

        const revoked = session(await owner(`revoked ${name}`));
        orm
          .update(schema.devices)
          .set({ revokedAt: api.clock.now })
          .where(eq(schema.devices.id, revoked.device.id))
          .run();
        const ended = session(await owner(`ended ${name}`));
        orm
          .update(schema.sessions)
          .set({ endedAt: api.clock.now })
          .where(eq(schema.sessions.deviceId, ended.device.id))
          .run();
        const idle = session(
          await owner(`idle ${name}`),
          api.clock.now - DEFAULT_AUTH_SETTINGS.sessionIdleMs,
        );
        const deactivatedId = await owner(`deactivated ${name}`);
        const deactivated = session(deactivatedId);
        orm
          .update(schema.users)
          .set({ status: 'deactivated' })
          .where(eq(schema.users.id, deactivatedId))
          .run();

        const answers = await Promise.all(
          [revoked, ended, idle, deactivated].map(async ({ headers }) => {
            const response = await request(route, headers);
            return [response.statusCode, code(response)];
          }),
        );

        expect(answers).toEqual([
          [401, 'DEVICE_NOT_PAIRED'],
          [401, 'UNAUTHENTICATED'],
          [401, 'UNAUTHENTICATED'],
          [401, 'UNAUTHENTICATED'],
        ]);
      },
    );

    it.each(PRESETS)('answers the %s preset as its permissions say', async (preset) => {
      const headers = await signedInAs(api, {
        login: `${preset}-${label(route)}`,
        presets: [preset],
      });

      const response = await request(route, headers);

      if (expected(route, preset) === 'through') {
        expect([401, 403]).not.toContain(response.statusCode);
      } else {
        expect(response.statusCode).toBe(403);
        expect(code(response)).toBe('FORBIDDEN');
      }
    });
  });
});
