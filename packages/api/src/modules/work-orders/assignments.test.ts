// Assignments, through PUT /work-orders/{id}/assignments: the acceptance criteria of
// docs/modules/work-orders.md 20 and 43, for the requests that add no one.
import { errorResponse, workOrder, type WorkOrder } from '@motoservice/contracts';
import { WORK_ORDER_PERFORMERS_MAX } from '@motoservice/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addClient,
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

let api: TestApi;
let clientId: string;
let vehicleId: string;
let receptionist: Record<string, string>;
let ownerId: string;
let anna: string;
let boris: string;
let ivan: string;

beforeEach(async () => {
  api = await buildTestApi();
  clientId = addClient(api.db, api.workshopId);
  vehicleId = addVehicle(api.db, api.workshopId, clientId);
  receptionist = await signedInAs(api, { login: 'receptionist', presets: ['receptionist'] });
  ownerId = await addUser(api.db, api.workshopId, { login: 'owner', presets: ['owner'] });
  anna = await addUser(api.db, api.workshopId, { login: 'anna', presets: ['mechanic'] });
  boris = await addUser(api.db, api.workshopId, { login: 'boris', presets: ['mechanic'] });
  ivan = await addUser(api.db, api.workshopId, { login: 'ivan', presets: ['mechanic'] });
});

afterEach(async () => {
  await api.app.close();
});

function errorCode(response: { json: () => unknown }): string {
  return errorResponse.parse(response.json()).error.code;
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

function assign(orderId: string, payload: object, headers: Record<string, string> = receptionist) {
  return api.app.inject({
    method: 'PUT',
    url: `/api/v1/work-orders/${orderId}/assignments`,
    headers,
    payload,
  });
}

async function assigned(
  orderId: string,
  payload: object,
  headers: Record<string, string> = receptionist,
): Promise<WorkOrder> {
  const response = await assign(orderId, payload, headers);
  expect(response.statusCode, response.body).toBe(200);
  return workOrder.parse(response.json());
}

interface AssignmentRow {
  readonly userId: string;
  readonly type: string;
  readonly assignedBy: string;
  readonly assignedAt: number;
}

/** The assignment rows of the order ORDER_ID, by type and user. */
function rowsOf(orderId: string): AssignmentRow[] {
  return api.db
    .prepare<[string], AssignmentRow>(
      `SELECT user_id AS userId, type, assigned_by AS assignedBy, assigned_at AS assignedAt
       FROM work_order_assignments WHERE work_order_id = ? ORDER BY type, user_id`,
    )
    .all(orderId);
}

/** The audit entries of the order ORDER_ID, the oldest first. */
function auditOf(orderId: string): { action: string; changes: string }[] {
  return api.db
    .prepare<[string], { action: string; changes: string }>(
      'SELECT action, changes FROM audit_log WHERE entity_id = ? ORDER BY at, id',
    )
    .all(orderId);
}

describe('assignments (criterion 20)', () => {
  it('that change nothing answer with the order as it is, whatever the version', async () => {
    const orderId = addOrder({ responsibleId: anna, performerIds: [boris, ivan] });

    const same = await assigned(orderId, {
      version: 99,
      responsibleId: anna,
      performerIds: [ivan, boris, ivan],
    });

    expect(same.version).toBe(1);
    expect(same.responsible?.id).toBe(anna);
    expect(auditOf(orderId)).toEqual([]);
  });

  it('remove the users a request leaves out, and keep those who stay, with who assigned them and when', async () => {
    const orderId = addOrder({ responsibleId: anna, performerIds: [boris, ivan] });
    api.clock.now = TEST_NOW + 60_000;

    const order = await assigned(orderId, {
      version: 1,
      responsibleId: null,
      performerIds: [boris],
    });

    expect(order).toMatchObject({ version: 2, responsible: null, updatedAt: TEST_NOW + 60_000 });
    expect(order.performers.map((performer) => performer.id)).toEqual([boris]);
    expect(rowsOf(orderId)).toEqual([
      { userId: boris, type: 'performer', assignedBy: ownerId, assignedAt: TEST_NOW },
    ]);
    const entries = auditOf(orderId);
    expect(entries.map((entry) => entry.action)).toEqual(['work_order.assignments_changed']);
    expect(JSON.parse(entries[0]?.changes ?? 'null')).toEqual({
      responsible_id: [anna, null],
      performer_ids: [[boris, ivan].sort(), [boris]],
    });
  });

  it('keep a user assigned earlier who has since been deactivated, while requests keep them', async () => {
    const orderId = addOrder({ responsibleId: anna, performerIds: [boris, ivan] });
    api.db.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").run(anna);

    const order = await assigned(orderId, {
      version: 1,
      responsibleId: anna,
      performerIds: [ivan],
    });

    expect(order.responsible).toMatchObject({ id: anna, active: false });
    expect(order.performers.map((performer) => performer.id)).toEqual([ivan]);
  });

  it('with an old version get CONFLICT when they change something', async () => {
    const orderId = addOrder({ responsibleId: anna, performerIds: [boris] });
    addWorkOrderItem(api.db, api.workshopId, orderId);

    const response = await assign(orderId, { version: 1, responsibleId: anna, performerIds: [] });

    expect([response.statusCode, errorCode(response)]).toEqual([409, 'CONFLICT']);
    expect(rowsOf(orderId).map((row) => row.userId)).toEqual([boris, anna]);
  });

  it('take at most 10 performer ids, duplicates included, and the database one responsible person', async () => {
    const orderId = addOrder({ responsibleId: anna });

    const response = await assign(orderId, {
      version: 1,
      responsibleId: anna,
      performerIds: Array.from({ length: WORK_ORDER_PERFORMERS_MAX + 1 }, () => boris),
    });

    expect([response.statusCode, errorCode(response)]).toEqual([400, 'VALIDATION_FAILED']);
    expect(() =>
      api.db
        .prepare(
          `INSERT INTO work_order_assignments
             (workshop_id, work_order_id, user_id, type, assigned_by, assigned_at)
           VALUES (?, ?, ?, 'responsible', ?, ?)`,
        )
        .run(api.workshopId, orderId, boris, ownerId, TEST_NOW),
    ).toThrow(/UNIQUE/);
  });
});

describe('the order of checks (criterion 43)', () => {
  it('answers WORK_ORDER_CLOSED or WORK_ORDER_CANCELLED before anything else, a request that changes nothing included', async () => {
    const closed = addOrder({ status: 'closed', responsibleId: anna });
    const cancelled = addOrder({ status: 'cancelled', responsibleId: anna });

    const answers = [
      await assign(closed, { version: 1, responsibleId: anna, performerIds: [] }),
      await assign(closed, { version: 0, responsibleId: null, performerIds: [] }),
      await assign(cancelled, { version: 1, responsibleId: anna, performerIds: [] }),
      await assign(cancelled, { version: 1, responsibleId: null, performerIds: [] }),
    ];

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual([
      [422, 'WORK_ORDER_CLOSED'],
      [422, 'WORK_ORDER_CLOSED'],
      [422, 'WORK_ORDER_CANCELLED'],
      [422, 'WORK_ORDER_CANCELLED'],
    ]);
    expect(rowsOf(closed).map((row) => row.userId)).toEqual([anna]);
  });

  it("is NOT_FOUND for an order outside the caller's scope, of another workshop, or none", async () => {
    const dispatcher = await signedInAs(api, {
      login: 'dispatcher',
      permissions: ['work_orders.read', 'work_orders.assign'],
    });
    const notTheirs = addOrder({ responsibleId: anna });
    const otherWorkshop = addWorkshop(api.db, 'Other workshop');
    const theirClient = addClient(api.db, otherWorkshop);
    const someone = await addUser(api.db, otherWorkshop, { login: 'someone' });
    const theirs = addWorkOrder(api.db, otherWorkshop, {
      clientId: theirClient,
      vehicleId: addVehicle(api.db, otherWorkshop, theirClient),
      createdBy: someone,
      responsibleId: someone,
    });

    const answers = [
      await assign(notTheirs, { version: 1, responsibleId: null, performerIds: [] }, dispatcher),
      await assign(theirs, { version: 1, responsibleId: null, performerIds: [] }),
      await assign('no-such-order', { version: 1, responsibleId: null, performerIds: [] }),
    ];

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual(
      Array.from({ length: 3 }, () => [404, 'NOT_FOUND']),
    );
    expect(rowsOf(notTheirs).map((row) => row.userId)).toEqual([anna]);
    expect(rowsOf(theirs).map((row) => row.userId)).toEqual([someone]);
  });
});
