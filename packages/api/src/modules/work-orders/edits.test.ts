// Edits of an order's header, through PATCH /work-orders/{id}: the acceptance criteria of
// docs/modules/work-orders.md 12 (an edit of a cancelled order), 21, 30, 32, 37, 42 and 43, and
// the review of #172: a closed or cancelled order, and a due date, are answered, never a 500.
import { errorResponse, workOrder, type WorkOrder } from '@motoservice/contracts';
import {
  WORK_ORDER_COMPLAINT_MAX_LENGTH,
  WORK_ORDER_CONDITION_MAX_LENGTH,
  WORK_ORDER_DIAGNOSTICS_MAX_LENGTH,
  WORK_ORDER_RECOMMENDATIONS_MAX_LENGTH,
  WORK_ORDER_RESULT_MAX_LENGTH,
} from '@motoservice/domain';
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
let receptionistId: string;

beforeEach(async () => {
  api = await buildTestApi();
  clientId = addClient(api.db, api.workshopId, { name: 'Anna Test' });
  vehicleId = addVehicle(api.db, api.workshopId, clientId);
  receptionist = await signedInAs(api, { login: 'receptionist', presets: ['receptionist'] });
  receptionistId = userId('receptionist');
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

/** Adds an order of the test client's vehicle, created by the receptionist unless ORDER says so. */
function addOrder(order: Partial<TestWorkOrder> = {}): string {
  return addWorkOrder(api.db, api.workshopId, {
    clientId,
    vehicleId,
    createdBy: receptionistId,
    ...order,
  });
}

function edit(orderId: string, payload: object, headers: Record<string, string> = receptionist) {
  return api.app.inject({
    method: 'PATCH',
    url: `/api/v1/work-orders/${orderId}`,
    headers,
    payload,
  });
}

async function edited(
  orderId: string,
  payload: object,
  headers: Record<string, string> = receptionist,
): Promise<WorkOrder> {
  const response = await edit(orderId, payload, headers);
  expect(response.statusCode, response.body).toBe(200);
  return workOrder.parse(response.json());
}

interface AuditRow {
  readonly action: string;
  readonly actorId: string;
  readonly at: number;
  readonly changes: string;
}

/** The audit entries of the order ORDER_ID, the oldest first. */
function auditOf(orderId: string): AuditRow[] {
  return api.db
    .prepare<[string], AuditRow>(
      'SELECT action, actor_id AS actorId, at, changes FROM audit_log WHERE entity_id = ? ORDER BY at, id',
    )
    .all(orderId);
}

describe('an edit', () => {
  it('changes the fields sent, raises the version, and records the texts by name only (WO-004, WO-005)', async () => {
    const orderId = addOrder({ complaint: 'Noise', dueOn: '2027-01-15' });
    api.clock.now = TEST_NOW + 60_000;

    const order = await edited(orderId, {
      version: 1,
      type: 'diagnostics',
      complaint: 'Noise from the engine at idle',
      diagnostics: 'Worn chain',
      result: '  Chain replaced  ',
      recommendations: 'Check the sprockets next time',
      dueOn: '2027-01-20',
    });

    expect(order).toMatchObject({
      type: 'diagnostics',
      complaint: 'Noise from the engine at idle',
      diagnostics: 'Worn chain',
      result: 'Chain replaced',
      recommendations: 'Check the sprockets next time',
      dueOn: '2027-01-20',
      version: 2,
      updatedAt: TEST_NOW + 60_000,
    });
    const entries = auditOf(orderId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'work_order.updated',
      actorId: receptionistId,
      at: TEST_NOW + 60_000,
    });
    expect(JSON.parse(entries[0]?.changes ?? 'null')).toEqual({
      type: ['repair', 'diagnostics'],
      due_on: ['2027-01-15', '2027-01-20'],
      complaint: [null, null],
      diagnostics: [null, null],
      result: [null, null],
      recommendations: [null, null],
    });
  });

  it('clears a text with null or an empty string, and the due date with null', async () => {
    const orderId = addOrder({
      complaint: 'Noise',
      diagnostics: 'Worn chain',
      dueOn: '2027-01-15',
    });

    const order = await edited(orderId, {
      version: 1,
      complaint: null,
      diagnostics: '  ',
      dueOn: null,
    });

    expect(order).toMatchObject({ complaint: null, diagnostics: null, dueOn: null, version: 2 });
    expect(JSON.parse(auditOf(orderId)[0]?.changes ?? 'null')).toEqual({
      due_on: ['2027-01-15', null],
      complaint: [null, null],
      diagnostics: [null, null],
    });
  });

  it('that changes nothing answers with the order as it is, with no new version or audit entry (criterion 37)', async () => {
    const orderId = addOrder({ complaint: 'Noise', dueOn: '2027-01-15' });
    addWorkOrderItem(api.db, api.workshopId, orderId);
    addWorkOrderItem(api.db, api.workshopId, orderId);
    addWorkOrderItem(api.db, api.workshopId, orderId);
    addWorkOrderItem(api.db, api.workshopId, orderId);

    const same = await edited(orderId, {
      version: 5,
      complaint: ' Noise ',
      type: 'repair',
      dueOn: '2027-01-15',
      diagnostics: null,
    });
    const old = await edit(orderId, { version: 4, complaint: 'Noise' });

    expect(same.version).toBe(5);
    expect(auditOf(orderId)).toEqual([]);
    expect([old.statusCode, errorCode(old)]).toEqual([409, 'CONFLICT']);
  });

  it('with an old version gets CONFLICT, and the change made first stays (criterion 30)', async () => {
    const orderId = addOrder({ complaint: 'Noise' });
    // Another user adds a line to the order they both read at version 1.
    addWorkOrderItem(api.db, api.workshopId, orderId, { name: 'Chain' });

    const late = await edit(orderId, { version: 1, complaint: 'Noise at idle' });

    expect([late.statusCode, errorCode(late)]).toEqual([409, 'CONFLICT']);
    const order = await edited(orderId, { version: 2 });
    expect(order).toMatchObject({ complaint: 'Noise', version: 2 });
    expect(order.items.map((item) => item.name)).toEqual(['Chain']);
  });

  it('refuses texts over their limits, and changes nothing', async () => {
    const orderId = addOrder({ status: 'draft', complaint: 'Noise' });
    const over = (max: number) => 'x'.repeat(max + 1);

    const answers = [
      await edit(orderId, { version: 1, complaint: over(WORK_ORDER_COMPLAINT_MAX_LENGTH) }),
      await edit(orderId, { version: 1, condition: over(WORK_ORDER_CONDITION_MAX_LENGTH) }),
      await edit(orderId, { version: 1, diagnostics: over(WORK_ORDER_DIAGNOSTICS_MAX_LENGTH) }),
      await edit(orderId, { version: 1, result: over(WORK_ORDER_RESULT_MAX_LENGTH) }),
      await edit(orderId, {
        version: 1,
        recommendations: over(WORK_ORDER_RECOMMENDATIONS_MAX_LENGTH),
      }),
    ];

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual(
      Array.from({ length: 5 }, () => [400, 'VALIDATION_FAILED']),
    );
    expect(await edited(orderId, { version: 1 })).toMatchObject({ complaint: 'Noise', version: 1 });
    expect(auditOf(orderId)).toEqual([]);
  });

  it('refuses a due date that is not a day of the calendar, on the field', async () => {
    const orderId = addOrder();

    for (const dueOn of ['2027-02-30', '2027-20-01', '2027-04-31']) {
      const response = await edit(orderId, { version: 1, dueOn });
      expect([response.statusCode, errorCode(response)], dueOn).toEqual([400, 'VALIDATION_FAILED']);
      expect(response.json()).toMatchObject({ error: { message: /dueOn/ } });
    }
    expect((await edited(orderId, { version: 1, dueOn: '2028-02-29' })).dueOn).toBe('2028-02-29');
  });

  it("lets a mechanic edit an order they're assigned to", async () => {
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });
    const orderId = addOrder({ status: 'in_progress', performerIds: [userId('mechanic')] });

    const order = await edited(orderId, { version: 1, diagnostics: 'Worn chain' }, mechanic);

    expect(order.diagnostics).toBe('Worn chain');
    expect(auditOf(orderId)[0]?.actorId).toBe(userId('mechanic'));
  });
});

describe('the condition at intake (decision 14, criterion 42)', () => {
  it('is fixed once the order is accepted', async () => {
    const orderId = addOrder({ condition: 'Scratch on the tank' });

    const answers = [
      await edit(orderId, { version: 1, condition: 'No scratch' }),
      await edit(orderId, { version: 1, condition: null }),
      await edit(orderId, { version: 1, condition: '', complaint: 'Noise' }),
    ];

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual(
      Array.from({ length: 3 }, () => [400, 'VALIDATION_FAILED']),
    );
    expect(answers[0]?.json()).toMatchObject({ error: { message: /condition/ } });
    // Sent as it is, it changes nothing, and the rest of the edit goes through.
    const order = await edited(orderId, {
      version: 1,
      condition: ' Scratch on the tank ',
      complaint: 'Noise',
    });
    expect(order).toMatchObject({ condition: 'Scratch on the tank', complaint: 'Noise' });
  });

  it("can still change on a draft's", async () => {
    const orderId = addOrder({ status: 'draft', condition: 'Scratch on the tank' });

    const order = await edited(orderId, { version: 1, condition: 'Scratch and a dent' });

    expect(order).toMatchObject({ condition: 'Scratch and a dent', version: 2 });
    expect(JSON.parse(auditOf(orderId)[0]?.changes ?? 'null')).toEqual({ condition: [null, null] });
  });

  it('with an old version gets CONFLICT first', async () => {
    const orderId = addOrder({ condition: 'Scratch on the tank' });
    addWorkOrderItem(api.db, api.workshopId, orderId);

    const response = await edit(orderId, { version: 1, condition: 'No scratch' });

    expect([response.statusCode, errorCode(response)]).toEqual([409, 'CONFLICT']);
  });
});

describe('a closed or cancelled order (criteria 12 and 43)', () => {
  it('answers WORK_ORDER_CLOSED or WORK_ORDER_CANCELLED before the version, and changes nothing', async () => {
    const closed = addOrder({ status: 'closed', complaint: 'Noise' });
    const cancelled = addOrder({ status: 'cancelled', complaint: 'Noise' });

    const answers = [
      await edit(closed, { version: 1, complaint: 'Changed' }),
      await edit(closed, { version: 0, complaint: 'Changed' }),
      await edit(closed, { version: 1 }),
      await edit(cancelled, { version: 1, complaint: 'Changed' }),
      await edit(cancelled, { version: 0, dueOn: '2027-02-01' }),
    ];

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual([
      [422, 'WORK_ORDER_CLOSED'],
      [422, 'WORK_ORDER_CLOSED'],
      [422, 'WORK_ORDER_CLOSED'],
      [422, 'WORK_ORDER_CANCELLED'],
      [422, 'WORK_ORDER_CANCELLED'],
    ]);
    const complaints = api.db
      .prepare<[], { complaint: string; version: number }>(
        'SELECT complaint, version FROM work_orders ORDER BY number',
      )
      .all();
    expect(complaints).toEqual([
      { complaint: 'Noise', version: 1 },
      { complaint: 'Noise', version: 1 },
    ]);
    expect(auditOf(closed)).toEqual([]);
  });
});

describe('the scope (decision 5, criteria 21 and 32)', () => {
  it('is NOT_FOUND for an order outside it, before its status or version', async () => {
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });
    const mechanicId = userId('mechanic');
    const notTheirs = addOrder({ responsibleId: receptionistId });
    const closedNotTheirs = addOrder({
      status: 'closed',
      vehicleId: addVehicle(api.db, api.workshopId, clientId),
    });
    // The history of a vehicle they work on: read, but closed to changes.
    const history = addOrder({ status: 'closed', complaint: 'Noise' });
    addOrder({ performerIds: [mechanicId] });

    const answers = [
      await edit(notTheirs, { version: 1, diagnostics: 'Worn chain' }, mechanic),
      await edit(closedNotTheirs, { version: 7, diagnostics: 'Worn chain' }, mechanic),
      await edit(history, { version: 1, diagnostics: 'Worn chain' }, mechanic),
    ];

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual([
      [404, 'NOT_FOUND'],
      [404, 'NOT_FOUND'],
      [422, 'WORK_ORDER_CLOSED'],
    ]);
  });

  it("is NOT_FOUND for another workshop's order, or none", async () => {
    const otherWorkshop = addWorkshop(api.db, 'Other workshop');
    const theirClient = addClient(api.db, otherWorkshop);
    const theirs = addWorkOrder(api.db, otherWorkshop, {
      clientId: theirClient,
      vehicleId: addVehicle(api.db, otherWorkshop, theirClient),
      createdBy: await addUser(api.db, otherWorkshop, { login: 'someone' }),
      complaint: 'Noise',
    });

    for (const response of [
      await edit(theirs, { version: 1, complaint: 'Changed' }),
      await edit('no-such-order', { version: 1, complaint: 'Changed' }),
    ]) {
      expect([response.statusCode, errorCode(response)]).toEqual([404, 'NOT_FOUND']);
    }
    expect(
      api.db
        .prepare<[string], { complaint: string }>('SELECT complaint FROM work_orders WHERE id = ?')
        .get(theirs),
    ).toEqual({ complaint: 'Noise' });
  });
});
