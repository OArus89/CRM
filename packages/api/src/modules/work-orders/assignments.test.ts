// Assignments, through PUT /work-orders/{id}/assignments, and whom GET /work-orders/assignees
// offers: the acceptance criteria of docs/modules/work-orders.md 20, 39 and 43.
import { assignableUsers, errorResponse, workOrder, type WorkOrder } from '@motoservice/contracts';
import { presetPermissions, WORK_ORDER_PERFORMERS_MAX } from '@motoservice/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addClient,
  addPresetSets,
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

/** The id of the user with LOGIN. */
function idOf(login: string): string {
  const row = api.db
    .prepare<[string], { id: string }>('SELECT id FROM users WHERE login = ?')
    .get(login);
  if (row === undefined) throw new Error(`No user ${login}`);
  return row.id;
}

/**
 * Adds users no order can be given to, each with what keeps them out: one deactivated, one who
 * doesn't see work orders, and one of another workshop.
 */
async function addUnassignable(): Promise<Record<string, string>> {
  const otherWorkshop = addWorkshop(api.db, 'Other workshop');
  return {
    deactivated: await addUser(api.db, api.workshopId, {
      login: 'gone',
      presets: ['mechanic'],
      status: 'deactivated',
    }),
    'without work_orders.read': await addUser(api.db, api.workshopId, {
      login: 'seller',
      presets: ['seller'],
    }),
    'of another workshop': await addUser(api.db, otherWorkshop, {
      login: 'stranger',
      presets: ['mechanic'],
    }),
  };
}

/** The version of the order ORDER_ID. */
function versionOf(orderId: string): number | undefined {
  return api.db
    .prepare<[string], { version: number }>('SELECT version FROM work_orders WHERE id = ?')
    .get(orderId)?.version;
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
  it('set a responsible person and three performers at the next version, and sent again answer with them until a second request replaces them', async () => {
    const me = idOf('receptionist');
    const orderId = addOrder();
    api.db.prepare('UPDATE work_orders SET version = 5 WHERE id = ?').run(orderId);
    api.clock.now = TEST_NOW + 60_000;
    const first = { version: 5, responsibleId: anna, performerIds: [ownerId, ivan, boris] };

    const order = await assigned(orderId, first);

    expect(order).toMatchObject({
      version: 6,
      responsible: { id: anna, name: 'anna', active: true },
    });
    expect(order.performers.map((performer) => performer.name)).toEqual(['boris', 'ivan', 'owner']);
    const rows = rowsOf(orderId);
    expect(rows.map(({ type, userId }) => `${type}:${userId}`)).toEqual(
      [
        `performer:${boris}`,
        `performer:${ivan}`,
        `performer:${ownerId}`,
        `responsible:${anna}`,
      ].sort(),
    );
    expect(
      new Set(rows.map(({ assignedBy, assignedAt }) => [assignedBy, assignedAt].join('@'))),
    ).toEqual(new Set([[me, TEST_NOW + 60_000].join('@')]));
    // Sent again after a lost answer, it finds its change made.
    expect((await assigned(orderId, first)).version).toBe(6);

    const replaced = await assigned(orderId, {
      version: 6,
      responsibleId: boris,
      performerIds: [anna],
    });

    expect(replaced).toMatchObject({ version: 7, responsible: { id: boris } });
    expect(replaced.performers.map((performer) => performer.id)).toEqual([anna]);
    // Sent again after it, the first request meets the second's change.
    const late = await assign(orderId, first);
    expect([late.statusCode, errorCode(late)]).toEqual([409, 'CONFLICT']);
    const entries = auditOf(orderId);
    expect(entries.map((entry) => entry.action)).toEqual([
      'work_order.assignments_changed',
      'work_order.assignments_changed',
    ]);
    expect(JSON.parse(entries[0]?.changes ?? 'null')).toEqual({
      responsible_id: [null, anna],
      performer_ids: [[], [boris, ivan, ownerId].sort()],
    });
  });

  it('refuse, as ASSIGNEE_NOT_ALLOWED, a deactivated user, one who does not see work orders, one of another workshop, and no one', async () => {
    const orderId = addOrder({ responsibleId: anna });
    const answers = [];
    for (const userId of Object.values(await addUnassignable())) {
      answers.push(await assign(orderId, { version: 1, responsibleId: userId, performerIds: [] }));
      answers.push(
        await assign(orderId, { version: 1, responsibleId: anna, performerIds: [boris, userId] }),
      );
    }
    answers.push(
      await assign(orderId, { version: 1, responsibleId: anna, performerIds: ['no-such-user'] }),
    );

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual(
      Array.from({ length: 7 }, () => [422, 'ASSIGNEE_NOT_ALLOWED']),
    );
    expect(answers[0]?.json()).toMatchObject({ error: { message: /work-orders\/assignees/ } });
    expect(rowsOf(orderId).map((row) => row.userId)).toEqual([anna]);
    expect(versionOf(orderId)).toBe(1);
    expect(auditOf(orderId)).toEqual([]);
  });

  it('let a finance user be assigned, whose work_orders.read_all implies work_orders.read', async () => {
    expect(presetPermissions('finance')).toContain('work_orders.read_all');
    expect(presetPermissions('finance')).not.toContain('work_orders.read');
    const finance = await addUser(api.db, api.workshopId, {
      login: 'finance',
      presets: ['finance'],
    });
    const orderId = addOrder();

    const order = await assigned(orderId, {
      version: 1,
      responsibleId: finance,
      performerIds: [finance],
    });

    expect(order.responsible?.id).toBe(finance);
    expect(order.performers.map((performer) => performer.id)).toEqual([finance]);
  });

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

  it('keep a user assigned earlier who has since lost work_orders.read, while requests keep them in their role', async () => {
    const orderId = addOrder({ responsibleId: anna, performerIds: [boris] });
    const sets = addPresetSets(api.db, api.workshopId);
    const moved = api.db
      .prepare(
        'UPDATE user_permission_sets SET permission_set_id = ? WHERE user_id = ? AND permission_set_id = ?',
      )
      .run(sets.seller, anna, sets.mechanic);
    expect(moved.changes).toBe(1);

    const order = await assigned(orderId, {
      version: 1,
      responsibleId: anna,
      performerIds: [boris, ivan],
    });

    expect(order.responsible).toEqual({ id: anna, name: 'anna', active: true });
    expect(order.performers.map((performer) => performer.id)).toEqual([boris, ivan]);
    const offered = await api.app.inject({
      method: 'GET',
      url: '/api/v1/work-orders/assignees',
      headers: receptionist,
    });
    expect(assignableUsers.parse(offered.json()).users.map((user) => user.id)).toEqual([
      boris,
      ivan,
      ownerId,
      idOf('receptionist'),
    ]);
  });

  it('check a user kept in a new role too, as a swap of the responsible person and a performer does', async () => {
    const orderId = addOrder({ responsibleId: anna, performerIds: [boris] });
    const swap = { version: 1, responsibleId: boris, performerIds: [anna] };
    api.db.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").run(boris);

    const refused = await assign(orderId, swap);

    expect([refused.statusCode, errorCode(refused)]).toEqual([422, 'ASSIGNEE_NOT_ALLOWED']);
    expect(rowsOf(orderId).map(({ type, userId }) => `${type}:${userId}`)).toEqual([
      `performer:${boris}`,
      `responsible:${anna}`,
    ]);
    api.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(boris);
    api.clock.now = TEST_NOW + 60_000;

    const swapped = await assigned(orderId, swap);

    expect(swapped).toMatchObject({ version: 2, responsible: { id: boris } });
    expect(swapped.performers.map((performer) => performer.id)).toEqual([anna]);
    const me = idOf('receptionist');
    expect(rowsOf(orderId)).toEqual([
      { userId: anna, type: 'performer', assignedBy: me, assignedAt: TEST_NOW + 60_000 },
      { userId: boris, type: 'responsible', assignedBy: me, assignedAt: TEST_NOW + 60_000 },
    ]);
  });

  it('refuse a deactivated responsible person moved to performer', async () => {
    const orderId = addOrder({ responsibleId: anna });
    api.db.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").run(anna);

    const demoted = await assign(orderId, {
      version: 1,
      responsibleId: boris,
      performerIds: [anna],
    });

    expect([demoted.statusCode, errorCode(demoted)]).toEqual([422, 'ASSIGNEE_NOT_ALLOWED']);
    expect(rowsOf(orderId).map(({ type, userId }) => `${type}:${userId}`)).toEqual([
      `responsible:${anna}`,
    ]);
    expect(versionOf(orderId)).toBe(1);
    expect(auditOf(orderId)).toEqual([]);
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

describe('the answer to a change (Assignments)', () => {
  it('is the card as the change left it, for a user who takes themselves off the order and then no longer sees it', async () => {
    const dispatcher = await signedInAs(api, {
      login: 'dispatcher',
      permissions: ['work_orders.read', 'work_orders.assign'],
    });
    const orderId = addOrder({ responsibleId: anna, performerIds: [idOf('dispatcher')] });
    const request = { version: 1, responsibleId: anna, performerIds: [] };

    const order = await assigned(orderId, request, dispatcher);

    expect(order).toMatchObject({
      id: orderId,
      version: 2,
      responsible: { id: anna },
      performers: [],
      client: { id: clientId },
    });
    expect(rowsOf(orderId).map((row) => row.userId)).toEqual([anna]);
    const card = await api.app.inject({
      method: 'GET',
      url: `/api/v1/work-orders/${orderId}`,
      headers: dispatcher,
    });
    const resent = await assign(orderId, request, dispatcher);
    expect([card, resent].map((response) => [response.statusCode, errorCode(response)])).toEqual([
      [404, 'NOT_FOUND'],
      [404, 'NOT_FOUND'],
    ]);
  });
});

describe('GET /work-orders/assignees (WO-007, criterion 39)', () => {
  it('lists the active users who see work orders, a finance user included, in name order', async () => {
    await addUnassignable();
    const finance = await addUser(api.db, api.workshopId, {
      login: 'finance',
      displayName: 'Fedor Finance',
      presets: ['finance'],
    });
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });

    const response = await api.app.inject({
      method: 'GET',
      url: '/api/v1/work-orders/assignees',
      headers: mechanic,
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(assignableUsers.parse(response.json())).toEqual({
      users: [
        { id: anna, name: 'anna' },
        { id: boris, name: 'boris' },
        { id: finance, name: 'Fedor Finance' },
        { id: ivan, name: 'ivan' },
        { id: idOf('mechanic'), name: 'mechanic' },
        { id: ownerId, name: 'owner' },
        { id: idOf('receptionist'), name: 'receptionist' },
      ],
    });
  });

  it('needs work_orders.read', async () => {
    const seller = await signedInAs(api, { login: 'seller', presets: ['seller'] });

    const response = await api.app.inject({
      method: 'GET',
      url: '/api/v1/work-orders/assignees',
      headers: seller,
    });

    expect([response.statusCode, errorCode(response)]).toEqual([403, 'FORBIDDEN']);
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
