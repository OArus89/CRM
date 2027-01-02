import { describe, expect, it } from 'vitest';
import { buildTestApi } from '../testing.ts';

const { app, routes } = await buildTestApi();
await app.close();

/** The permissions each route requires, as the module docs' tables give them. */
const DOCUMENTED: readonly (readonly [method: string, url: string, codes: readonly string[]])[] = [
  // docs/modules/clients.md, Permissions.
  ['GET', '/api/v1/clients', ['clients.read']],
  ['POST', '/api/v1/clients/duplicates', ['clients.read']],
  ['POST', '/api/v1/clients', ['clients.create']],
  ['GET', '/api/v1/clients/:clientId', ['clients.read']],
  ['PATCH', '/api/v1/clients/:clientId', ['clients.edit']],
  ['POST', '/api/v1/clients/:clientId/archive', ['clients.archive']],
  ['POST', '/api/v1/clients/:clientId/restore', ['clients.archive']],
  // docs/modules/vehicles.md, Permissions.
  ['GET', '/api/v1/vehicles', ['vehicles.read']],
  ['POST', '/api/v1/vehicles/duplicates', ['vehicles.read']],
  ['POST', '/api/v1/vehicles', ['vehicles.create']],
  ['GET', '/api/v1/vehicles/:vehicleId', ['vehicles.read']],
  ['PATCH', '/api/v1/vehicles/:vehicleId', ['vehicles.edit']],
  ['POST', '/api/v1/vehicles/:vehicleId/archive', ['vehicles.archive']],
  ['POST', '/api/v1/vehicles/:vehicleId/restore', ['vehicles.archive']],
  ['GET', '/api/v1/vehicles/:vehicleId/readings', ['vehicles.read']],
  ['POST', '/api/v1/vehicles/:vehicleId/readings', ['readings.create']],
  // docs/modules/services.md, API.
  ['GET', '/api/v1/services', ['services.read']],
  ['GET', '/api/v1/services/categories', ['services.read']],
  ['POST', '/api/v1/services', ['services.create']],
  ['GET', '/api/v1/services/:serviceId', ['services.read']],
  ['PATCH', '/api/v1/services/:serviceId', ['services.edit']],
  ['POST', '/api/v1/services/:serviceId/archive', ['services.archive']],
  ['POST', '/api/v1/services/:serviceId/restore', ['services.archive']],
  // docs/modules/users.md, API.
  ['GET', '/api/v1/users', ['users.manage']],
  ['POST', '/api/v1/users', ['users.manage']],
  ['GET', '/api/v1/users/:userId', ['users.manage']],
  ['PATCH', '/api/v1/users/:userId', ['users.manage']],
  ['POST', '/api/v1/users/:userId/reset-password', ['users.manage']],
  ['POST', '/api/v1/users/:userId/deactivate', ['users.manage']],
  ['POST', '/api/v1/users/:userId/reactivate', ['users.manage']],
  ['POST', '/api/v1/users/:userId/sessions/:sessionId/end', ['users.manage']],
  ['GET', '/api/v1/permission-sets', ['users.manage']],
  // docs/modules/work-orders.md, API: the codes before the semicolon. The use cases check the
  // others when a request needs them.
  ['GET', '/api/v1/work-orders', ['work_orders.read']],
  ['POST', '/api/v1/work-orders', ['work_orders.read', 'work_orders.create']],
  ['GET', '/api/v1/work-orders/assignees', ['work_orders.read']],
  ['GET', '/api/v1/work-orders/:workOrderId', ['work_orders.read']],
  ['PATCH', '/api/v1/work-orders/:workOrderId', ['work_orders.read', 'work_orders.edit']],
  ['POST', '/api/v1/work-orders/:workOrderId/items', ['work_orders.read', 'work_orders.edit']],
  [
    'PATCH',
    '/api/v1/work-orders/:workOrderId/items/:itemId',
    ['work_orders.read', 'work_orders.edit'],
  ],
  [
    'DELETE',
    '/api/v1/work-orders/:workOrderId/items/:itemId',
    ['work_orders.read', 'work_orders.edit'],
  ],
  [
    'PUT',
    '/api/v1/work-orders/:workOrderId/assignments',
    ['work_orders.read', 'work_orders.assign'],
  ],
  ['POST', '/api/v1/work-orders/:workOrderId/status', ['work_orders.read', 'work_orders.status']],
  ['POST', '/api/v1/work-orders/:workOrderId/cancel', ['work_orders.read', 'work_orders.cancel']],
  [
    'POST',
    '/api/v1/work-orders/:workOrderId/approvals',
    ['work_orders.read', 'work_orders.approve'],
  ],
  ['GET', '/api/v1/work-orders/:workOrderId/approvals', ['work_orders.read']],
  ['POST', '/api/v1/work-orders/:workOrderId/close', ['work_orders.read', 'work_orders.close']],
  ['GET', '/api/v1/work-orders/:workOrderId/status-history', ['work_orders.read']],
  ['GET', '/api/v1/work-orders/:workOrderId/comments', ['work_orders.read']],
  [
    'POST',
    '/api/v1/work-orders/:workOrderId/comments',
    ['work_orders.read', 'work_orders.comment'],
  ],
  ['GET', '/api/v1/work-orders/:workOrderId/changes', ['work_orders.read', 'audit.read']],
  ['GET', '/api/v1/workshop', ['workshop.edit']],
  ['PATCH', '/api/v1/workshop', ['workshop.edit']],
];

describe('the routes of the R1 modules', () => {
  it.each(DOCUMENTED)('%s %s requires %j, as the module doc says', (method, url, codes) => {
    const route = routes.find((each) => each.method === method && each.url === url);

    expect(route?.access).toEqual({ requires: codes });
  });

  it('are all in the table', () => {
    // Fastify answers HEAD for each GET by itself.
    const modules = routes.filter(
      ({ method, url }) =>
        method !== 'HEAD' &&
        /^\/api\/v1\/(clients|vehicles|services|users|permission-sets|work-orders|workshop)\b/.test(
          url,
        ),
    );

    expect(modules.map(({ method, url }) => `${method} ${url}`).sort()).toEqual(
      DOCUMENTED.map(([method, url]) => `${method} ${url}`).sort(),
    );
  });

  it('let any signed-in user change their own password', () => {
    const route = routes.find(
      (each) => each.method === 'POST' && each.url === '/api/v1/auth/change-password',
    );

    expect(route?.access).toEqual({ signedIn: true });
  });
});
