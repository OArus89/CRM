// The card of a work order, and the scope every route that names an order keeps: the acceptance
// criteria of docs/modules/work-orders.md 10 (nextStatuses), 21, 32 and 40, and the card's parts
// that #161 fills: lines, sums and estimate decisions.
import { errorResponse, workOrder, type WorkOrder } from '@motoservice/contracts';
import { newId, ormOf, schema } from '@motoservice/db';
import {
  lineAmounts,
  presetPermissions,
  withImpliedPermissions,
  type PermissionCode,
} from '@motoservice/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addClient,
  addReading,
  addUser,
  addVehicle,
  addWorkOrder,
  addWorkOrderItem,
  addWorkshop,
  buildTestApi,
  signedInAs,
  TEST_NOW,
  type TestApi,
  type TestWorkOrder,
} from '../../testing.ts';
import type { Caller } from '../../platform/auth/caller.ts';
import { changedCardOf } from './card.ts';

let api: TestApi;
let clientId: string;
let vehicleId: string;
let owner: Record<string, string>;
let ownerId: string;

beforeEach(async () => {
  api = await buildTestApi();
  clientId = addClient(api.db, api.workshopId, { name: 'Anna Test', phone: '+7 926 125-45-67' });
  vehicleId = addVehicle(api.db, api.workshopId, clientId, {
    year: 2019,
    registration: '1234 AB 77',
  });
  owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });
  ownerId = userId('owner');
});

afterEach(async () => {
  await api.app.close();
});

function errorCode(response: { json: () => unknown }): string {
  return errorResponse.parse(response.json()).error.code;
}

/** The id of the user with LOGIN. */
function userId(login: string): string {
  const row = api.db
    .prepare<[string], { id: string }>('SELECT id FROM users WHERE login = ?')
    .get(login);
  if (row === undefined) throw new Error(`No user ${login}`);
  return row.id;
}

/** Adds an order of the test client's vehicle, created by the owner unless ORDER says otherwise. */
function addOrder(order: Partial<TestWorkOrder> = {}): string {
  return addWorkOrder(api.db, api.workshopId, {
    clientId,
    vehicleId,
    createdBy: ownerId,
    ...order,
  });
}

function getCard(orderId: string, headers: Record<string, string> = owner) {
  return api.app.inject({ method: 'GET', url: `/api/v1/work-orders/${orderId}`, headers });
}

async function card(orderId: string, headers: Record<string, string> = owner): Promise<WorkOrder> {
  const response = await getCard(orderId, headers);
  expect(response.statusCode, response.body).toBe(200);
  return workOrder.parse(response.json());
}

/**
 * Records a decision on the estimate of the order ORDER_ID, as approve_estimate (#161) will: the
 * next version, with the order's priced lines as they are now, each with its id and amount.
 */
function addDecision(
  orderId: string,
  decision: 'approved' | 'declined',
  {
    at = TEST_NOW,
    version,
    comment = null,
  }: { at?: number; version: number; comment?: string | null },
): void {
  const lines = api.db
    .prepare<
      [string],
      {
        id: string;
        kind: string;
        name: string;
        unit: string;
        quantity: number;
        price: number;
        discountBp: number;
        amount: number;
      }
    >(
      `SELECT id, kind, name, unit, quantity, price, discount_bp AS discountBp, amount
       FROM work_order_items WHERE work_order_id = ? AND price IS NOT NULL`,
    )
    .all(orderId);
  ormOf(api.db)
    .insert(schema.workOrderApprovals)
    .values({
      id: newId(at),
      workshopId: api.workshopId,
      workOrderId: orderId,
      estimateVersion: version,
      amount: lines.reduce((sum, line) => sum + line.amount, 0),
      items: JSON.stringify(lines),
      decision,
      method: 'phone',
      comment,
      recordedBy: ownerId,
      createdAt: at,
    })
    .run();
}

/** USER_ID signed in with PERMISSIONS, as the route guard hands a use case its caller. */
function callerWith(userId: string, permissions: readonly PermissionCode[]): Caller {
  return {
    workshopId: api.workshopId,
    device: { id: 'a-device', kind: 'pc' },
    session: { id: 'a-session', expiresAt: TEST_NOW + 3_600_000 },
    user: { id: userId, login: 'someone', displayName: 'someone' },
    permissions: withImpliedPermissions(permissions),
    mustChangePassword: false,
  };
}

describe('the card a change answers with (changedCardOf)', () => {
  it('shows the client, and the comments of the estimate decisions, only as the scope the change found', async () => {
    const mechanicId = await addUser(api.db, api.workshopId, {
      login: 'mechanic',
      presets: ['mechanic'],
    });
    const orderId = addOrder({
      status: 'ready',
      items: [{ name: 'Diagnostics', price: 1_000_000 }],
    });
    addDecision(orderId, 'approved', { version: 1, comment: 'Agreed by phone with Anna Test' });
    const caller = callerWith(mechanicId, presetPermissions('mechanic'));

    const history = changedCardOf(api.db, caller, orderId, TEST_NOW, 'history');
    const full = changedCardOf(api.db, caller, orderId, TEST_NOW, 'full');

    expect([history.client, history.approvedEstimate?.comment]).toEqual([null, null]);
    expect([full.client?.id, full.approvedEstimate?.comment]).toEqual([
      clientId,
      'Agreed by phone with Anna Test',
    ]);
  });
});

describe('the card', () => {
  it('shows the lines, labor first in the order added, with their amounts and sums (WO-006, WO-010)', async () => {
    const mechanicId = await addUser(api.db, api.workshopId, {
      login: 'mechanic',
      displayName: 'Ivan Mechanic',
      presets: ['mechanic'],
    });
    const orderId = addOrder({
      performerIds: [mechanicId],
      items: [
        { kind: 'material', name: 'Oil', unit: 'liter', price: 150_000, quantity: 1500 },
        {
          name: 'Chain cleaning',
          price: 33_333,
          discountBp: 1000,
          performerId: mechanicId,
          createdAt: TEST_NOW + 1,
        },
        { kind: 'material', name: 'Washer', price: null, createdAt: TEST_NOW + 2 },
        { name: 'Bolt check', price: 1, quantity: 500, createdAt: TEST_NOW + 3 },
      ],
    });

    const order = await card(orderId);

    expect(
      order.items.map(({ name, undiscountedAmount, discountAmount, amount, performerName }) => [
        name,
        undiscountedAmount,
        discountAmount,
        amount,
        performerName,
      ]),
    ).toEqual([
      ['Chain cleaning', 33_333, 3333, 30_000, 'Ivan Mechanic'],
      ['Bolt check', 1, 0, 1, null],
      ['Oil', 225_000, 0, 225_000, null],
      ['Washer', null, null, null, null],
    ]);
    expect(order).toMatchObject({
      undiscountedTotal: 258_334,
      discountTotal: 3333,
      total: 255_001,
      unpricedCount: 1,
      approvedEstimate: null,
      lastDecision: null,
    });
    // Before any approval, no line is marked either way.
    expect(order.items.map((item) => item.approved)).toEqual([null, null, null, null]);
    expect(order.items[0]).toMatchObject({
      kind: 'labor',
      unit: 'service',
      quantity: 1000,
      price: 33_333,
      discountBp: 1000,
      performerId: mechanicId,
      amount: lineAmounts({ price: 33_333, quantity: 1000, discountBp: 1000 }).amount,
    });
  });

  it('marks the lines against the newest approved estimate, and shows the newest decision (WO-009, criterion 18)', async () => {
    const orderId = addOrder({ items: [{ name: 'Diagnostics', price: 1_000_000 }] });
    addDecision(orderId, 'approved', { version: 1 });
    const added = addWorkOrderItem(api.db, api.workshopId, orderId, {
      name: 'Chain',
      price: 150_000,
      createdAt: TEST_NOW + 1,
    });

    const approved = await card(orderId);

    expect(approved.approvedEstimate).toMatchObject({
      estimateVersion: 1,
      decision: 'approved',
      method: 'phone',
      amount: 1_000_000,
      recordedById: ownerId,
      recordedByName: 'owner',
    });
    expect(approved.lastDecision).toEqual(approved.approvedEstimate);
    expect(approved.total).toBe(1_150_000);
    expect(approved.items.map(({ name, approved: marked }) => [name, marked])).toEqual([
      ['Diagnostics', true],
      ['Chain', false],
    ]);

    // A declined version after it: the marks still follow version 1.
    addDecision(orderId, 'declined', { version: 2, at: TEST_NOW + 2 });
    const declined = await card(orderId);

    expect(declined.approvedEstimate?.estimateVersion).toBe(1);
    expect(declined.lastDecision).toMatchObject({ estimateVersion: 2, decision: 'declined' });
    expect(declined.items.find((item) => item.id === added)?.approved).toBe(false);

    // A line whose amount changed since the approval isn't the approved one.
    api.db
      .prepare(
        'UPDATE work_order_items SET amount = amount + 1 WHERE work_order_id = ? AND name = ?',
      )
      .run(orderId, 'Diagnostics');
    expect((await card(orderId)).items[0]?.approved).toBe(false);
  });

  it('shows the client, the vehicle with its newest readings, and the readings entered with the order', async () => {
    const orderId = addOrder();
    addReading(api.db, api.workshopId, vehicleId, ownerId, {
      value: 12_000,
      takenOn: '2026-12-01',
      workOrderId: orderId,
    });
    addReading(api.db, api.workshopId, vehicleId, ownerId, {
      value: 12_100,
      takenOn: '2026-12-02',
      workOrderId: orderId,
    });
    addReading(api.db, api.workshopId, vehicleId, ownerId, {
      value: 12_500,
      takenOn: '2026-12-20',
    });
    addReading(api.db, api.workshopId, vehicleId, ownerId, {
      type: 'engine_hours',
      value: 95,
      takenOn: '2026-12-20',
    });
    // Another order's reading isn't this one's.
    addReading(api.db, api.workshopId, vehicleId, ownerId, {
      value: 11_000,
      takenOn: '2026-11-01',
      workOrderId: addOrder({ status: 'closed' }),
    });

    const order = await card(orderId);

    expect(order.client).toEqual({
      id: clientId,
      name: 'Anna Test',
      phone: '+7 926 125-45-67',
      archived: false,
    });
    expect(order.vehicle).toMatchObject({
      id: vehicleId,
      make: 'Honda',
      model: 'CB500X',
      year: 2019,
      registration: '1234 AB 77',
      archived: false,
      lastMileage: { value: 12_500, workOrderId: null },
      lastEngineHours: { value: 95, unit: 'h' },
    });
    expect(order.readings.map((reading) => [reading.value, reading.workOrderId])).toEqual([
      [12_100, orderId],
      [12_000, orderId],
    ]);
  });

  it('keeps showing an archived client and vehicle (spec §15 case 6)', async () => {
    const orderId = addOrder();
    api.db.prepare('UPDATE clients SET archived_at = ? WHERE id = ?').run(TEST_NOW, clientId);
    api.db.prepare('UPDATE vehicles SET archived_at = ? WHERE id = ?').run(TEST_NOW, vehicleId);

    const order = await card(orderId);

    expect(order.client?.archived).toBe(true);
    expect(order.vehicle.archived).toBe(true);
  });

  it('shows the assignees, a deactivated one marked, performers in name order (WO-007, criterion 39)', async () => {
    const boris = await addUser(api.db, api.workshopId, {
      login: 'boris',
      displayName: 'Boris',
      presets: ['mechanic'],
      status: 'deactivated',
    });
    const anna = await addUser(api.db, api.workshopId, {
      login: 'anna',
      displayName: 'anna',
      presets: ['mechanic'],
    });
    const orderId = addOrder({ responsibleId: boris, performerIds: [boris, anna] });

    const order = await card(orderId);

    expect(order.responsible).toEqual({ id: boris, name: 'Boris', active: false });
    expect(order.performers).toEqual([
      { id: anna, name: 'anna', active: true },
      { id: boris, name: 'Boris', active: false },
    ]);
  });

  it('shows the newest status change, with its reason', async () => {
    const orderId = addOrder({
      status: 'on_hold',
      heldFrom: 'awaiting_parts',
      reason: 'Waiting for the chain',
    });

    const order = await card(orderId);

    expect(order).toMatchObject({ status: 'on_hold', heldFrom: 'awaiting_parts' });
    expect(order.lastStatusChange).toMatchObject({
      oldStatus: null,
      newStatus: 'on_hold',
      comment: 'Waiting for the chain',
      authorId: ownerId,
      authorName: 'owner',
    });
  });

  it('lists the statuses the caller may move the order to (criterion 10)', async () => {
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });
    const finance = await signedInAs(api, { login: 'finance', presets: ['finance'] });
    const orderId = addOrder({ status: 'in_progress', performerIds: [userId('mechanic')] });
    const heldId = addOrder({ status: 'on_hold', heldFrom: 'awaiting_parts' });

    expect((await card(orderId, mechanic)).nextStatuses).toEqual([
      'diagnostics',
      'awaiting_approval',
      'awaiting_parts',
      'quality_check',
      'on_hold',
    ]);
    expect((await card(orderId, finance)).nextStatuses).toEqual([]);
    expect(
      (await card(heldId)).nextStatuses.filter((status) => status === 'awaiting_parts'),
    ).toEqual(['awaiting_parts']);
  });

  it("is overdue when due before today in the workshop's time zone, unless its work is done (criterion 40)", async () => {
    const yesterday = '2026-12-29';
    const overdue = addOrder({ status: 'in_progress', dueOn: yesterday });
    const ready = addOrder({ status: 'ready', dueOn: yesterday });
    const heldFromReady = addOrder({ status: 'on_hold', heldFrom: 'ready', dueOn: yesterday });
    const dueToday = addOrder({ status: 'in_progress', dueOn: '2026-12-30' });

    expect(
      await Promise.all(
        [overdue, ready, heldFromReady, dueToday].map(async (id) => (await card(id)).overdue),
      ),
    ).toEqual([true, false, false, false]);

    // 00:30 on 31 December in Moscow is still 30 December in UTC.
    api.clock.now = Date.UTC(2026, 11, 30, 21, 30);
    expect((await card(dueToday)).overdue).toBe(true);
  });

  it('is NOT_FOUND for an order of another workshop, or none (criterion 32)', async () => {
    const otherWorkshop = addWorkshop(api.db, 'Other workshop');
    const theirClient = addClient(api.db, otherWorkshop);
    const theirs = addWorkOrder(api.db, otherWorkshop, {
      clientId: theirClient,
      vehicleId: addVehicle(api.db, otherWorkshop, theirClient),
      createdBy: await addUser(api.db, otherWorkshop, { login: 'someone' }),
    });

    for (const response of [await getCard(theirs), await getCard('no-such-order')]) {
      expect([response.statusCode, errorCode(response)]).toEqual([404, 'NOT_FOUND']);
    }
  });
});

describe('the scope (decisions 5 and 15, criterion 21)', () => {
  let mechanic: Record<string, string>;
  let mechanicId: string;

  beforeEach(async () => {
    mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });
    mechanicId = userId('mechanic');
  });

  it('lets a mechanic read the orders assigned to them, and no other', async () => {
    const asPerformer = addOrder({ performerIds: [mechanicId] });
    const asResponsible = addOrder({ responsibleId: mechanicId });
    const someoneElses = addOrder({ responsibleId: ownerId });
    const unassigned = addOrder();

    expect((await card(asPerformer, mechanic)).client?.id).toBe(clientId);
    expect((await card(asResponsible, mechanic)).client?.id).toBe(clientId);
    for (const orderId of [someoneElses, unassigned]) {
      const response = await getCard(orderId, mechanic);
      expect([response.statusCode, errorCode(response)]).toEqual([404, 'NOT_FOUND']);
    }
  });

  it('lets a user without work_orders.read_all read the orders they created, assigned or not', async () => {
    const creator = await signedInAs(api, {
      login: 'creator',
      permissions: ['work_orders.read', 'work_orders.create'],
    });
    const theirs = addOrder({ createdBy: userId('creator') });
    const others = addOrder();

    expect((await card(theirs, creator)).id).toBe(theirs);
    expect((await getCard(others, creator)).statusCode).toBe(404);
  });

  it('lets a mechanic read the closed orders of a vehicle they work on, without the client', async () => {
    const history = addOrder({ status: 'closed', createdAt: TEST_NOW - 2 });
    const cancelled = addOrder({ status: 'cancelled', createdAt: TEST_NOW - 1 });
    const otherVehicle = addVehicle(api.db, api.workshopId, clientId);
    const otherVehicleClosed = addOrder({ vehicleId: otherVehicle, status: 'closed' });
    const assigned = addOrder({ performerIds: [mechanicId] });

    const seen = await card(history, mechanic);

    expect(seen.client).toBeNull();
    expect(seen.vehicle.id).toBe(vehicleId);
    for (const orderId of [cancelled, otherVehicleClosed]) {
      expect((await getCard(orderId, mechanic)).statusCode).toBe(404);
    }
    // Assigned to a closed order, they see it in full.
    const theirClosed = addOrder({ status: 'closed', responsibleId: mechanicId });
    expect((await card(theirClosed, mechanic)).client?.id).toBe(clientId);

    // Once their open order of the vehicle is done, its history is out of their sight.
    api.db.prepare('DELETE FROM work_order_assignments WHERE work_order_id = ?').run(assigned);
    expect((await getCard(history, mechanic)).statusCode).toBe(404);
  });

  it('keeps the history from a user whose open order of the vehicle they only created', async () => {
    const creator = await signedInAs(api, {
      login: 'creator',
      permissions: ['work_orders.read', 'work_orders.create'],
    });
    const history = addOrder({ status: 'closed' });
    const theirs = addOrder({ createdBy: userId('creator') });

    expect((await card(theirs, creator)).client?.id).toBe(clientId);
    expect((await getCard(history, creator)).statusCode).toBe(404);
  });

  it("hides the comments of the estimate decisions on an order seen only as a vehicle's history", async () => {
    const history = addOrder({
      status: 'ready',
      items: [{ name: 'Diagnostics', price: 1_000_000 }],
    });
    addDecision(history, 'approved', {
      version: 1,
      comment: 'Agreed by phone with Anna Test, +7 926 125-45-67',
    });
    addDecision(history, 'declined', {
      version: 2,
      at: TEST_NOW + 1,
      comment: 'Anna Test declined the extra work',
    });
    // Closed once its decisions are in: the database freezes them then.
    api.db
      .prepare("UPDATE work_orders SET status = 'closed', closed_at = ? WHERE id = ?")
      .run(TEST_NOW + 2, history);
    addOrder({ performerIds: [mechanicId] });

    const seen = await card(history, mechanic);
    const full = await card(history);

    expect(seen.client).toBeNull();
    expect(seen.approvedEstimate).toMatchObject({
      estimateVersion: 1,
      decision: 'approved',
      amount: 1_000_000,
      comment: null,
    });
    expect(seen.lastDecision).toMatchObject({ estimateVersion: 2, comment: null });
    expect([full.approvedEstimate?.comment, full.lastDecision?.comment]).toEqual([
      'Agreed by phone with Anna Test, +7 926 125-45-67',
      'Anna Test declined the extra work',
    ]);
  });

  it('lets a user who holds work_orders.read_all read every order, with its client', async () => {
    const finance = await signedInAs(api, { login: 'finance', presets: ['finance'] });
    const orderId = addOrder({ status: 'closed' });

    expect((await card(orderId, finance)).client?.id).toBe(clientId);
  });
});
