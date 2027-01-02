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
];

describe('the routes of clients and vehicles', () => {
  it.each(DOCUMENTED)('%s %s requires %s, as the module doc says', (method, url, code) => {
    const route = routes.find((each) => each.method === method && each.url === url);

    expect(route?.access).toEqual({ requires: [code] });
  });

  it('are all in the table', () => {
    // Fastify answers HEAD for each GET by itself.
    const modules = routes.filter(
      ({ method, url }) => method !== 'HEAD' && /^\/api\/v1\/(clients|vehicles)\b/.test(url),
    );

    expect(modules.map(({ method, url }) => `${method} ${url}`).sort()).toEqual(
      DOCUMENTED.map(([method, url]) => `${method} ${url}`).sort(),
    );
  });
});
