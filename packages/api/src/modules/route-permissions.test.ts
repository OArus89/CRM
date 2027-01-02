import { describe, expect, it } from 'vitest';
import { buildTestApi } from '../testing.ts';

const { app, routes } = await buildTestApi();
await app.close();

/** The permission each route requires, as the module docs' tables give it. */
const DOCUMENTED: readonly (readonly [method: string, url: string, code: string])[] = [
  // docs/modules/clients.md, Permissions.
  ['GET', '/api/v1/clients', 'clients.read'],
  ['POST', '/api/v1/clients/duplicates', 'clients.read'],
  ['POST', '/api/v1/clients', 'clients.create'],
  ['GET', '/api/v1/clients/:clientId', 'clients.read'],
  ['PATCH', '/api/v1/clients/:clientId', 'clients.edit'],
  ['POST', '/api/v1/clients/:clientId/archive', 'clients.archive'],
  ['POST', '/api/v1/clients/:clientId/restore', 'clients.archive'],
  // docs/modules/vehicles.md, Permissions.
  ['GET', '/api/v1/vehicles', 'vehicles.read'],
  ['POST', '/api/v1/vehicles/duplicates', 'vehicles.read'],
  ['POST', '/api/v1/vehicles', 'vehicles.create'],
  ['GET', '/api/v1/vehicles/:vehicleId', 'vehicles.read'],
  ['PATCH', '/api/v1/vehicles/:vehicleId', 'vehicles.edit'],
  ['POST', '/api/v1/vehicles/:vehicleId/archive', 'vehicles.archive'],
  ['POST', '/api/v1/vehicles/:vehicleId/restore', 'vehicles.archive'],
  ['GET', '/api/v1/vehicles/:vehicleId/readings', 'vehicles.read'],
  ['POST', '/api/v1/vehicles/:vehicleId/readings', 'readings.create'],
  // docs/modules/services.md, API.
  ['GET', '/api/v1/services', 'services.read'],
  ['GET', '/api/v1/services/categories', 'services.read'],
  ['POST', '/api/v1/services', 'services.create'],
  ['GET', '/api/v1/services/:serviceId', 'services.read'],
  ['PATCH', '/api/v1/services/:serviceId', 'services.edit'],
  ['POST', '/api/v1/services/:serviceId/archive', 'services.archive'],
  ['POST', '/api/v1/services/:serviceId/restore', 'services.archive'],
];

describe('the routes of clients, vehicles and services', () => {
  it.each(DOCUMENTED)('%s %s requires %s, as the module doc says', (method, url, code) => {
    const route = routes.find((each) => each.method === method && each.url === url);

    expect(route?.access).toEqual({ requires: [code] });
  });

  it('are all in the table', () => {
    // Fastify answers HEAD for each GET by itself.
    const modules = routes.filter(
      ({ method, url }) =>
        method !== 'HEAD' && /^\/api\/v1\/(clients|vehicles|services)\b/.test(url),
    );

    expect(modules.map(({ method, url }) => `${method} ${url}`).sort()).toEqual(
      DOCUMENTED.map(([method, url]) => `${method} ${url}`).sort(),
    );
  });
});

/** The permission each route of users requires: docs/modules/users.md, API. */
const USERS: readonly (readonly [method: string, url: string, code: string])[] = [
  ['GET', '/api/v1/users', 'users.manage'],
  ['POST', '/api/v1/users', 'users.manage'],
  ['GET', '/api/v1/users/:userId', 'users.manage'],
  ['PATCH', '/api/v1/users/:userId', 'users.manage'],
  ['POST', '/api/v1/users/:userId/reset-password', 'users.manage'],
  ['POST', '/api/v1/users/:userId/deactivate', 'users.manage'],
  ['POST', '/api/v1/users/:userId/reactivate', 'users.manage'],
  ['POST', '/api/v1/users/:userId/sessions/:sessionId/end', 'users.manage'],
  ['GET', '/api/v1/permission-sets', 'users.manage'],
];

describe('the routes of users', () => {
  it.each(USERS)('%s %s requires %s, as the module doc says', (method, url, code) => {
    const route = routes.find((each) => each.method === method && each.url === url);

    expect(route?.access).toEqual({ requires: [code] });
  });

  it('are all in the table', () => {
    const modules = routes.filter(
      ({ method, url }) => method !== 'HEAD' && /^\/api\/v1\/(users|permission-sets)\b/.test(url),
    );

    expect(modules.map(({ method, url }) => `${method} ${url}`).sort()).toEqual(
      USERS.map(([method, url]) => `${method} ${url}`).sort(),
    );
  });

  it('let any signed-in user change their own password', () => {
    const route = routes.find(
      (each) => each.method === 'POST' && each.url === '/api/v1/auth/change-password',
    );

    expect(route?.access).toEqual({ signedIn: true });
  });
});
