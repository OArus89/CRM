import { errorResponse } from '@motoservice/contracts';
import { ormOf, schema } from '@motoservice/db';
import {
  DISCOUNT_BP_MAX,
  ITEM_PRICE_MAX,
  ITEM_QUANTITY_MAX,
  lineAmounts,
  WORK_ORDER_PERFORMERS_MAX,
} from '@motoservice/domain';
import { asc, eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import {
  addClient,
  addService,
  addUser,
  addVehicle,
  addWorkOrder,
  addWorkOrderItem,
  buildTestApi,
  signedInAs,
  TEST_NOW,
} from '../../testing.ts';

const api = await buildTestApi();
const { app } = api;
afterAll(() => app.close());

/** The owner, who holds every permission on work orders. */
const owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });

const ORDER = '/api/v1/work-orders/an-order';
const LINE = `${ORDER}/items/a-line`;
const KEY = { 'idempotency-key': 'test-key' };

function code(response: { json: () => unknown }): string {
  return errorResponse.parse(response.json()).error.code;
}

function send(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
  headers: Record<string, string> = {},
) {
  return app.inject({ method, url, headers: { ...owner, ...headers }, payload });
}

const create = (payload: object, headers: Record<string, string> = KEY) =>
  send('POST', '/api/v1/work-orders', payload, headers);

const addLine = (payload: object, headers: Record<string, string> = KEY) =>
  send('POST', `${ORDER}/items`, payload, headers);

const intake = { status: 'accepted', clientId: 'a-client', vehicleId: 'a-vehicle', type: 'repair' };
const labor = {
  version: 1,
  kind: 'labor',
  name: 'Chain cleaning',
  unit: 'service',
  quantity: 1000,
};

/** Expects each of RESPONSES to be a refusal by the schema. */
function expectRefused(responses: readonly { statusCode: number; json: () => unknown }[]): void {
  for (const [index, response] of responses.entries()) {
    expect(response.statusCode, `request ${index}`).toBe(400);
    expect(code(response)).toBe('VALIDATION_FAILED');
  }
}

// The contracts of #158: #159 to #162 replace the stubs and these tests.
describe('the routes of work orders', () => {
  it('answer NOT_IMPLEMENTED until their use cases land, once a request passes its schema', async () => {
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });
    const finance = await signedInAs(api, { login: 'finance', presets: ['finance'] });

    for (const response of [
      await send('GET', '/api/v1/work-orders'),
      // Finance reads work orders through work_orders.read_all, which implies work_orders.read.
      await app.inject({ method: 'GET', url: '/api/v1/work-orders', headers: finance }),
      await send(
        'GET',
        '/api/v1/work-orders?status=draft,accepted&type=repair,tuning&assigneeId=me',
      ),
      await send('GET', '/api/v1/work-orders?status=active&query=125&limit=200'),
      await create({
        ...intake,
        complaint: 'Noise from the engine',
        condition: 'Scratch on the tank',
        dueOn: '2027-01-15',
        responsibleId: 'a-user',
        performerIds: ['a-user', 'a-user'],
        readings: { mileage: { value: 12_345 }, engineHours: { value: 0, reason: 'New engine' } },
      }),
      await create({ ...intake, status: 'draft', readings: {} }),
      await send('GET', '/api/v1/work-orders/assignees'),
      await send('GET', ORDER),
      await send('PATCH', ORDER, { version: 1, complaint: null, diagnostics: '', dueOn: null }),
      await send('PUT', `${ORDER}/assignments`, {
        version: 1,
        responsibleId: null,
        performerIds: [],
      }),
      await addLine(labor),
      await addLine({
        version: 1,
        kind: 'labor',
        serviceId: 'a-service',
        price: 0,
        quantity: ITEM_QUANTITY_MAX,
        discountBp: DISCOUNT_BP_MAX,
        performerId: 'a-user',
      }),
      await addLine({
        version: 1,
        kind: 'material',
        name: 'Oil',
        unit: 'liter',
        quantity: 3500,
        price: ITEM_PRICE_MAX,
        comment: null,
      }),
      await send('PATCH', LINE, { version: 1, quantity: 1, comment: '', performerId: null }),
      await send('DELETE', `${LINE}?version=3`),
      // A draft is a status too: the use case answers TRANSITION_NOT_ALLOWED.
      await send('POST', `${ORDER}/status`, { version: 1, status: 'draft' }),
      await app.inject({
        method: 'POST',
        url: `${ORDER}/status`,
        headers: mechanic,
        payload: { version: 1, status: 'on_hold', comment: 'Waiting for the client' },
      }),
      await send('POST', `${ORDER}/cancel`, {
        version: 1,
        reason: 'The client changed their mind',
      }),
      await send('GET', `${ORDER}/status-history?limit=10`),
      await send(
        'POST',
        `${ORDER}/approvals`,
        { version: 1, decision: 'approved', method: 'phone', comment: 'Agreed by phone' },
        KEY,
      ),
      await send('GET', `${ORDER}/approvals`),
      await send('POST', `${ORDER}/close`, { version: 1 }, KEY),
      await send('GET', `${ORDER}/comments`),
      await send('POST', `${ORDER}/comments`, { text: 'Called the client' }, KEY),
      await send('GET', `${ORDER}/changes`),
    ]) {
      expect(response.statusCode, response.body).toBe(501);
      expect(code(response)).toBe('NOT_IMPLEMENTED');
    }
  });

  it('refuse a posting without an Idempotency-Key', async () => {
    expectRefused([
      await create(intake, {}),
      await addLine(labor, {}),
      await send('POST', `${ORDER}/approvals`, {
        version: 1,
        decision: 'approved',
        method: 'phone',
      }),
      await send('POST', `${ORDER}/close`, { version: 1 }),
      await send('POST', `${ORDER}/comments`, { text: 'Called the client' }),
    ]);
  });

  it('refuse a draft that holds a reading (WO-002)', async () => {
    expectRefused([
      await create({ ...intake, status: 'draft', readings: { mileage: { value: 100 } } }),
      await create({ ...intake, status: 'draft', readings: { engineHours: { value: 10 } } }),
    ]);
  });

  it('need a client, a vehicle, a type and a status to create with, and know their codes', async () => {
    expectRefused([
      await create({ ...intake, clientId: undefined }),
      await create({ ...intake, vehicleId: '' }),
      await create({ ...intake, type: undefined }),
      await create({ ...intake, type: 'painting' }),
      await create({ ...intake, status: 'in_progress' }),
      await create({ ...intake, dueOn: '15.01.2027' }),
      await create({ ...intake, readings: { mileage: { value: -1 } } }),
      await create({
        ...intake,
        performerIds: Array.from({ length: WORK_ORDER_PERFORMERS_MAX + 1 }, (_, n) => `user-${n}`),
      }),
    ]);
  });

  it('keep quantities, prices and discounts to whole numbers within their limits', async () => {
    expectRefused([
      await addLine({ ...labor, quantity: 0 }),
      await addLine({ ...labor, quantity: ITEM_QUANTITY_MAX + 1 }),
      await addLine({ ...labor, quantity: 1.5 }),
      await addLine({ ...labor, price: -1 }),
      await addLine({ ...labor, price: ITEM_PRICE_MAX + 1 }),
      await addLine({ ...labor, price: 1500.5 }),
      await addLine({ ...labor, price: '1500' }),
      // A price once set is changed, never cleared.
      await addLine({ ...labor, price: null }),
      await addLine({ ...labor, discountBp: DISCOUNT_BP_MAX + 1 }),
      await addLine({ ...labor, discountBp: -1 }),
      await send('PATCH', LINE, { version: 1, price: null }),
      await send('PATCH', LINE, { version: 1, quantity: 0 }),
      await send('DELETE', `${LINE}?version=one`),
      await send('DELETE', LINE),
    ]);
  });

  it('refuse a line that mixes a service with a name of its own, or a material with labor fields (WO-006)', async () => {
    const fromList = { version: 1, kind: 'labor', serviceId: 'a-service', quantity: 1000 };
    const material = { version: 1, kind: 'material', name: 'Oil', unit: 'liter', quantity: 1000 };

    expectRefused([
      await addLine({ ...fromList, name: 'Oil change' }),
      await addLine({ ...fromList, unit: 'hour' }),
      await addLine({ ...labor, name: undefined }),
      await addLine({ ...labor, unit: undefined }),
      await addLine({ ...labor, unit: 'bucket' }),
      await addLine({ ...material, serviceId: 'a-service' }),
      await addLine({ ...material, performerId: 'a-user' }),
      await addLine({ ...labor, kind: 'part' }),
    ]);
  });

  it('keep closed and cancelled off the status route, which has routes of their own', async () => {
    expectRefused([
      await send('POST', `${ORDER}/status`, { version: 1, status: 'closed' }),
      await send('POST', `${ORDER}/status`, { version: 1, status: 'cancelled' }),
      await send('POST', `${ORDER}/status`, { version: 1, status: 'paused' }),
      await send('POST', `${ORDER}/status`, { status: 'in_progress' }),
    ]);
  });

  it('refuse list filters they do not know', async () => {
    expectRefused([
      await send('GET', '/api/v1/work-orders?status=paused'),
      await send('GET', '/api/v1/work-orders?status=open,closed'),
      await send('GET', '/api/v1/work-orders?status=draft,'),
      await send('GET', '/api/v1/work-orders?type=painting'),
      await send('GET', '/api/v1/work-orders?type=all'),
      await send('GET', `/api/v1/work-orders?query=${'1'.repeat(201)}`),
    ]);
  });

  it('refuse assignments without both parts, or with too many performers', async () => {
    expectRefused([
      await send('PUT', `${ORDER}/assignments`, { version: 1, performerIds: [] }),
      await send('PUT', `${ORDER}/assignments`, { version: 1, responsibleId: null }),
      await send('PUT', `${ORDER}/assignments`, {
        version: 1,
        responsibleId: null,
        performerIds: Array.from({ length: WORK_ORDER_PERFORMERS_MAX + 1 }, () => 'a-user'),
      }),
    ]);
  });

  it('refuse an estimate decision or a method they do not know, and a blank comment', async () => {
    const decision = { version: 1, decision: 'approved', method: 'phone' };

    expectRefused([
      await send('POST', `${ORDER}/approvals`, { ...decision, decision: 'maybe' }, KEY),
      await send('POST', `${ORDER}/approvals`, { ...decision, method: 'telepathy' }, KEY),
      await send('POST', `${ORDER}/comments`, { text: '   ' }, KEY),
      await send('POST', `${ORDER}/comments`, { text: 'x'.repeat(2001) }, KEY),
    ]);
  });

  it('carry no amount and no total in any request (WO-010)', () => {
    const document = app.swagger() as {
      paths: Record<string, Record<string, { requestBody?: unknown }>>;
      components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
    };
    const bodies = Object.entries(document.paths)
      .filter(([path]) => path.startsWith('/api/v1/work-orders'))
      .flatMap(([, operations]) => Object.values(operations))
      .map((operation) => JSON.stringify(operation.requestBody ?? null))
      .flatMap((body) => [...body.matchAll(/#\/components\/schemas\/(\w+)/g)].map((m) => m[1]));

    expect(bodies.length).toBeGreaterThanOrEqual(10);
    for (const name of bodies) {
      const properties = Object.keys(document.components.schemas[name ?? '']?.properties ?? {});
      expect(properties, name).not.toEqual(
        expect.arrayContaining([expect.stringMatching(/amount|total/i)]),
      );
    }
  });
});

describe('the test factories', () => {
  it('number the orders of a workshop from its counter, as the server will', async () => {
    const authorId = await addUser(api.db, api.workshopId, { login: 'factory-author' });
    const clientId = addClient(api.db, api.workshopId);
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    const order = { clientId, vehicleId, createdBy: authorId };

    const first = addWorkOrder(api.db, api.workshopId, order);
    const draft = addWorkOrder(api.db, api.workshopId, { ...order, status: 'draft' });
    const held = addWorkOrder(api.db, api.workshopId, {
      ...order,
      status: 'on_hold',
      heldFrom: 'awaiting_parts',
      reason: 'Waiting for a part',
    });
    const rows = ormOf(api.db)
      .select()
      .from(schema.workOrders)
      .where(eq(schema.workOrders.clientId, clientId))
      .orderBy(asc(schema.workOrders.number))
      .all();

    expect(
      rows.map(({ id, number, status, heldFrom, acceptedAt }) => ({
        id,
        number,
        status,
        heldFrom,
        acceptedAt,
      })),
    ).toEqual([
      { id: first, number: 1, status: 'accepted', heldFrom: null, acceptedAt: TEST_NOW },
      { id: draft, number: 2, status: 'draft', heldFrom: null, acceptedAt: null },
      { id: held, number: 3, status: 'on_hold', heldFrom: 'awaiting_parts', acceptedAt: TEST_NOW },
    ]);
    expect(
      ormOf(api.db)
        .select({
          newStatus: schema.workOrderStatusHistory.newStatus,
          comment: schema.workOrderStatusHistory.comment,
        })
        .from(schema.workOrderStatusHistory)
        .where(eq(schema.workOrderStatusHistory.workOrderId, held))
        .all(),
    ).toEqual([{ newStatus: 'on_hold', comment: 'Waiting for a part' }]);
  });

  it('add lines with the amounts the server computes, and close an order after them', async () => {
    const authorId = await addUser(api.db, api.workshopId, { login: 'closing-author' });
    const clientId = addClient(api.db, api.workshopId);
    const vehicleId = addVehicle(api.db, api.workshopId, clientId);
    const serviceId = addService(api.db, api.workshopId, { price: 150_000, unit: 'hour' });

    const closed = addWorkOrder(api.db, api.workshopId, {
      clientId,
      vehicleId,
      createdBy: authorId,
      status: 'closed',
      responsibleId: authorId,
      performerIds: [authorId],
      items: [
        // Criterion 13's lines.
        { price: 33_333, quantity: 1000, discountBp: 1000 },
        { serviceId, name: 'Oil change', unit: 'hour', price: 150_000, quantity: 1500 },
        { kind: 'material', name: 'Washer', unit: 'piece', price: 1, quantity: 500 },
      ],
    });
    const open = addWorkOrder(api.db, api.workshopId, { clientId, vehicleId, createdBy: authorId });
    addWorkOrderItem(api.db, api.workshopId, open, { price: null });
    addWorkOrderItem(api.db, api.workshopId, open, { price: 100_000, discountBp: 500 });
    const orders = ormOf(api.db)
      .select()
      .from(schema.workOrders)
      .where(eq(schema.workOrders.clientId, clientId))
      .all();

    expect(orders.find(({ id }) => id === closed)).toMatchObject({
      status: 'closed',
      closedAt: TEST_NOW,
      total: 255_001,
      currency: 'RUB',
      version: 1,
    });
    expect(orders.find(({ id }) => id === open)).toMatchObject({
      status: 'accepted',
      total: lineAmounts({ price: 100_000, quantity: 1000, discountBp: 500 }).amount,
      version: 3,
    });
    expect(
      ormOf(api.db)
        .select({ type: schema.workOrderAssignments.type })
        .from(schema.workOrderAssignments)
        .where(eq(schema.workOrderAssignments.workOrderId, closed))
        .all()
        .map(({ type }) => type)
        .sort(),
    ).toEqual(['performer', 'responsible']);
    // The database keeps a closed order as it is.
    expect(() => addWorkOrderItem(api.db, api.workshopId, closed)).toThrow(
      'the lines of a closed or cancelled work order never change',
    );
  });
});
