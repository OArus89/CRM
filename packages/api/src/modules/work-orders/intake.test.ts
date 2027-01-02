// Intake, create_work_order, through its route: the acceptance criteria of
// docs/modules/work-orders.md 1, 2, 3, 5, 7, 8 and 45, and 32 for a create.
import { errorResponse, workOrder, type WorkOrder } from '@motoservice/contracts';
import {
  nextStatuses,
  presetPermissions,
  withImpliedPermissions,
  WORK_ORDER_COMPLAINT_MAX_LENGTH,
  WORK_ORDER_CONDITION_MAX_LENGTH,
} from '@motoservice/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addClient,
  addReading,
  addUser,
  addVehicle,
  addWorkOrder,
  addWorkshop,
  buildTestApi,
  signedInAs,
  TEST_NOW,
  type TestApi,
} from '../../testing.ts';

const VIN = 'JH2PC40A0XM000001';
/** Today in the workshop's time zone, Europe/Moscow, at TEST_NOW. */
const TODAY = '2026-12-30';

let api: TestApi;
let clientId: string;
let vehicleId: string;
/** Holds every code of work orders and readings.create, but not readings.lower. */
let receptionist: Record<string, string>;

beforeEach(async () => {
  api = await buildTestApi();
  clientId = addClient(api.db, api.workshopId, { name: 'Anna Test', phone: '+7 926 125-45-67' });
  vehicleId = addVehicle(api.db, api.workshopId, clientId, { year: 2019, vin: VIN });
  receptionist = await signedInAs(api, { login: 'receptionist', presets: ['receptionist'] });
});

afterEach(async () => {
  await api.app.close();
});

let keys = 0;

/** A new Idempotency-Key, as a client makes one for each new posting. */
function newKey(): string {
  keys += 1;
  return `intake-key-${keys}`;
}

function errorCode(response: { json: () => unknown }): string {
  return errorResponse.parse(response.json()).error.code;
}

function create(
  payload: object,
  {
    headers = receptionist,
    key = newKey(),
  }: { headers?: Record<string, string>; key?: string } = {},
) {
  return api.app.inject({
    method: 'POST',
    url: '/api/v1/work-orders',
    headers: { ...headers, 'idempotency-key': key },
    payload,
  });
}

/** An intake of the test vehicle, as the form sends it at its simplest. */
function intake(fields: object = {}): object {
  return { status: 'accepted', clientId, vehicleId, type: 'repair', ...fields };
}

/** Creates an order as the receptionist, and answers with its card. */
async function created(fields: object = {}): Promise<WorkOrder> {
  const response = await create(intake(fields));
  expect(response.statusCode, response.body).toBe(201);
  return workOrder.parse(response.json());
}

/** The id of the user with LOGIN. */
function userId(login: string): string {
  const row = api.db
    .prepare<[string], { id: string }>('SELECT id FROM users WHERE login = ?')
    .get(login);
  if (row === undefined) throw new Error(`No user ${login}`);
  return row.id;
}

function count(table: string): number {
  return (
    api.db.prepare<[], { n: number }>(`SELECT count(*) AS n FROM ${table}`).get()?.n ?? Number.NaN
  );
}

/** The number the last order took, or undefined before the first. */
function lastNumber(): number | undefined {
  return api.db
    .prepare<[], { lastNumber: number }>(
      "SELECT last_number AS lastNumber FROM document_counters WHERE document_type = 'work_order'",
    )
    .get()?.lastNumber;
}

interface AuditRow {
  readonly action: string;
  readonly actorId: string;
  readonly at: number;
  readonly changes: string | null;
}

/** The audit entries of the entity ENTITY_ID, the oldest first. */
function auditOf(entityId: string): AuditRow[] {
  return api.db
    .prepare<[string], AuditRow>(
      'SELECT action, actor_id AS actorId, at, changes FROM audit_log WHERE entity_id = ? ORDER BY at, id',
    )
    .all(entityId);
}

/** The changes an audit entry records. */
function changesIn(entry: AuditRow | undefined): unknown {
  return JSON.parse(entry?.changes ?? 'null');
}

/** Nothing an intake keeps: no order, no number, no reading but those given, no stored key. */
function expectNothingKept(readings = 0): void {
  expect(count('work_orders')).toBe(0);
  expect(lastNumber()).toBeUndefined();
  expect(count('work_order_status_history')).toBe(0);
  expect(count('vehicle_readings')).toBe(readings);
  expect(count('operations')).toBe(0);
  expect(api.db.prepare("SELECT 1 FROM audit_log WHERE entity_type = 'work_order'").get()).toBe(
    undefined,
  );
}

describe('intake (criterion 1)', () => {
  it('takes in a vehicle: its number, the intake time, the status history, the reading and an audit entry', async () => {
    const me = userId('receptionist');
    addReading(api.db, api.workshopId, vehicleId, me, { value: 12_000, takenOn: '2026-12-01' });

    const order = await created({
      complaint: 'Noise from the engine',
      condition: 'Scratch on the tank',
      dueOn: '2027-01-15',
      readings: { mileage: { value: 12_345 } },
    });

    const reading = {
      id: order.readings[0]?.id,
      type: 'mileage',
      value: 12_345,
      unit: 'km',
      takenOn: TODAY,
      reason: null,
      authorId: me,
      authorName: 'receptionist',
      createdAt: TEST_NOW,
      workOrderId: order.id,
    };
    expect(order).toEqual({
      id: order.id,
      number: 1,
      type: 'repair',
      status: 'accepted',
      heldFrom: null,
      lastStatusChange: {
        id: order.lastStatusChange.id,
        oldStatus: null,
        newStatus: 'accepted',
        comment: null,
        authorId: me,
        authorName: 'receptionist',
        createdAt: TEST_NOW,
      },
      client: { id: clientId, name: 'Anna Test', phone: '+7 926 125-45-67', archived: false },
      vehicle: {
        id: vehicleId,
        make: 'Honda',
        model: 'CB500X',
        year: 2019,
        vin: VIN,
        registration: null,
        mileageUnit: 'km',
        archived: false,
        lastMileage: reading,
        lastEngineHours: null,
      },
      readings: [reading],
      complaint: 'Noise from the engine',
      condition: 'Scratch on the tank',
      diagnostics: null,
      result: null,
      recommendations: null,
      dueOn: '2027-01-15',
      overdue: false,
      items: [],
      undiscountedTotal: 0,
      discountTotal: 0,
      total: 0,
      unpricedCount: 0,
      currency: 'RUB',
      approvedEstimate: null,
      lastDecision: null,
      responsible: null,
      performers: [],
      nextStatuses: [
        ...nextStatuses(
          { status: 'accepted', heldFrom: null },
          withImpliedPermissions(presetPermissions('receptionist')),
        ),
      ],
      acceptedAt: TEST_NOW,
      closedAt: null,
      cancelledAt: null,
      createdById: me,
      createdByName: 'receptionist',
      version: 1,
      createdAt: TEST_NOW,
      updatedAt: TEST_NOW,
    });
    expect(order.nextStatuses).toContain('cancelled');

    // The reading joins the vehicle's history, with the order as its source.
    const history = await api.app.inject({
      method: 'GET',
      url: `/api/v1/vehicles/${vehicleId}/readings`,
      headers: receptionist,
    });
    expect(history.json()).toMatchObject({
      readings: [
        { value: 12_345, workOrderId: order.id },
        { value: 12_000, workOrderId: null },
      ],
    });

    const [entry, ...more] = auditOf(order.id);
    expect(more).toEqual([]);
    expect(entry).toMatchObject({ action: 'work_order.created', actorId: me, at: TEST_NOW });
    // By name only, the complaint and the condition: their texts stay out of the log.
    expect(changesIn(entry)).toEqual({
      type: [null, 'repair'],
      status: [null, 'accepted'],
      client_id: [null, clientId],
      vehicle_id: [null, vehicleId],
      due_on: [null, '2027-01-15'],
      complaint: [null, null],
      condition: [null, null],
    });
    expect(changesIn(auditOf(reading.id ?? '')[0])).toEqual({
      vehicle_id: [null, vehicleId],
      type: [null, 'mileage'],
      value: [null, 12_345],
      unit: [null, 'km'],
      taken_on: [null, TODAY],
      has_reason: [null, false],
      work_order_id: [null, order.id],
    });
    const log = api.db.prepare<[], { changes: string }>('SELECT changes FROM audit_log').all();
    expect(JSON.stringify(log)).not.toMatch(/Noise|Scratch/);
  });

  it("dates the readings today in the workshop's time zone, whatever the date in UTC", async () => {
    // 00:30 on 31 December in Moscow is still 30 December in UTC.
    const now = Date.UTC(2026, 11, 30, 21, 30);
    api.clock.now = now;

    const order = await created({
      readings: { mileage: { value: 100 }, engineHours: { value: 10 } },
    });

    expect(order.readings.map((reading) => reading.takenOn)).toEqual(['2026-12-31', '2026-12-31']);
    expect(order).toMatchObject({ acceptedAt: now, createdAt: now });
  });

  it('refuses texts over their limits, and keeps one at its limit once trimmed', async () => {
    const answers = [
      await create(intake({ complaint: 'x'.repeat(WORK_ORDER_COMPLAINT_MAX_LENGTH + 1) })),
      await create(intake({ condition: 'x'.repeat(WORK_ORDER_CONDITION_MAX_LENGTH + 1) })),
    ];

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual(
      Array.from({ length: 2 }, () => [400, 'VALIDATION_FAILED']),
    );
    expectNothingKept();
    const atLimit = await created({
      complaint: ` ${'x'.repeat(WORK_ORDER_COMPLAINT_MAX_LENGTH)} `,
    });
    expect(atLimit.complaint).toHaveLength(WORK_ORDER_COMPLAINT_MAX_LENGTH);
  });

  it('keeps texts trimmed, a blank one as none, and takes engine hours in h', async () => {
    const order = await created({
      complaint: '  Noise from the engine  ',
      condition: ' \u200b ',
      readings: { engineHours: { value: 1234 } },
    });

    expect(order).toMatchObject({ complaint: 'Noise from the engine', condition: null });
    expect(order.readings).toMatchObject([{ type: 'engine_hours', value: 1234, unit: 'h' }]);
    expect(changesIn(auditOf(order.id)[0])).not.toHaveProperty('condition');
  });

  it("takes mileage in the vehicle's unit, whose history starts over with it", async () => {
    const inMiles = addVehicle(api.db, api.workshopId, clientId, { mileageUnit: 'mi' });
    addReading(api.db, api.workshopId, inMiles, userId('receptionist'), {
      value: 20_000,
      unit: 'km',
      takenOn: '2026-12-01',
    });

    const order = await created({ vehicleId: inMiles, readings: { mileage: { value: 100 } } });

    expect(order.readings).toMatchObject([{ value: 100, unit: 'mi' }]);
    expect(order.vehicle.lastMileage).toMatchObject({ value: 100, unit: 'mi' });
  });

  it('creates a draft, with no intake time, to finish later (WO-002, criterion 45)', async () => {
    const draft = await created({ status: 'draft', readings: {} });

    expect(draft).toMatchObject({ status: 'draft', acceptedAt: null, readings: [] });
    expect(draft.lastStatusChange).toMatchObject({ oldStatus: null, newStatus: 'draft' });
    expect(changesIn(auditOf(draft.id)[0])).toMatchObject({ status: [null, 'draft'] });

    const withReading = await create(
      intake({ status: 'draft', readings: { mileage: { value: 100 } } }),
    );
    expect([withReading.statusCode, errorCode(withReading)]).toEqual([400, 'VALIDATION_FAILED']);
  });
});

describe('numbers (criterion 2)', () => {
  it('numbers orders from the counter, and a refused create takes no number', async () => {
    api.db
      .prepare(
        "INSERT INTO document_counters (workshop_id, document_type, last_number) VALUES (?, 'work_order', 41)",
      )
      .run(api.workshopId);
    const otherClient = addClient(api.db, api.workshopId, { name: 'Boris Test' });

    const first = await created();
    const second = await created({ status: 'draft' });
    const refused = await create(intake({ clientId: otherClient }));
    const third = await created();

    expect([first.number, second.number, third.number]).toEqual([42, 43, 44]);
    expect(errorCode(refused)).toBe('VEHICLE_NOT_OF_CLIENT');
    expect(lastNumber()).toBe(44);
    // The database refuses a second No. 42 in the workshop.
    expect(() =>
      api.db.prepare('UPDATE work_orders SET number = 42 WHERE id = ?').run(second.id),
    ).toThrow(/UNIQUE/);
  });

  it("counts each workshop's orders apart", async () => {
    const otherWorkshop = addWorkshop(api.db, 'Other workshop');
    const theirClient = addClient(api.db, otherWorkshop);
    addWorkOrder(api.db, otherWorkshop, {
      clientId: theirClient,
      vehicleId: addVehicle(api.db, otherWorkshop, theirClient),
      createdBy: await addUser(api.db, otherWorkshop, { login: 'someone' }),
    });

    expect((await created()).number).toBe(1);
  });
});

describe('the client-vehicle check (criteria 3, 7 and 32)', () => {
  it("refuses another client's vehicle, and keeps nothing: no order, number or reading (spec §15 case 3)", async () => {
    const otherClient = addClient(api.db, api.workshopId, { name: 'Boris Test' });
    const key = newKey();

    const refused = await create(
      intake({ clientId: otherClient, readings: { mileage: { value: 12_345 } } }),
      { key },
    );

    expect([refused.statusCode, errorCode(refused)]).toEqual([422, 'VEHICLE_NOT_OF_CLIENT']);
    expectNothingKept();
    // A refusal is never stored: the key works once its cause is gone.
    const fixed = await create(intake({ readings: { mileage: { value: 12_345 } } }), { key });
    expect(fixed.statusCode).toBe(201);
    expect(workOrder.parse(fixed.json()).number).toBe(1);
  });

  it('refuses an unknown or archived client or vehicle, and those of another workshop', async () => {
    const archivedClient = addClient(api.db, api.workshopId, { archivedAt: TEST_NOW });
    const archivedVehicle = addVehicle(api.db, api.workshopId, clientId, { archivedAt: TEST_NOW });
    const otherWorkshop = addWorkshop(api.db, 'Other workshop');
    const theirClient = addClient(api.db, otherWorkshop);
    const theirVehicle = addVehicle(api.db, otherWorkshop, theirClient);

    const answers = [
      await create(intake({ clientId: 'no-such-client' })),
      await create(intake({ clientId: archivedClient })),
      await create(intake({ vehicleId: 'no-such-vehicle' })),
      await create(intake({ vehicleId: archivedVehicle })),
      await create(intake({ clientId: theirClient, vehicleId: theirVehicle })),
      await create(intake({ vehicleId: theirVehicle })),
      // The client is checked first.
      await create(intake({ clientId: archivedClient, vehicleId: 'no-such-vehicle' })),
    ];

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual([
      [422, 'CLIENT_NOT_FOUND'],
      [422, 'CLIENT_ARCHIVED'],
      [422, 'VEHICLE_NOT_FOUND'],
      [422, 'VEHICLE_ARCHIVED'],
      [422, 'CLIENT_NOT_FOUND'],
      [422, 'VEHICLE_NOT_FOUND'],
      [422, 'CLIENT_ARCHIVED'],
    ]);
    expectNothingKept();
  });
});

describe('readings at intake (criterion 5)', () => {
  beforeEach(() => {
    const me = userId('receptionist');
    addReading(api.db, api.workshopId, vehicleId, me, { value: 12_345, takenOn: '2026-12-01' });
    addReading(api.db, api.workshopId, vehicleId, me, {
      type: 'engine_hours',
      value: 200,
      takenOn: '2026-12-01',
    });
  });

  it('needs readings.create', async () => {
    const clerk = await signedInAs(api, {
      login: 'clerk',
      permissions: ['work_orders.read', 'work_orders.create'],
    });

    const refused = await create(intake({ readings: { mileage: { value: 13_000 } } }), {
      headers: clerk,
    });
    const alone = await create(intake(), { headers: clerk });

    expect([refused.statusCode, errorCode(refused)]).toEqual([403, 'FORBIDDEN']);
    expect(refused.json()).toMatchObject({ error: { message: /readings\.create/ } });
    expect(alone.statusCode).toBe(201);
  });

  it('refuses one out of order without readings.lower, and keeps nothing', async () => {
    const answers = [
      await create(intake({ readings: { mileage: { value: 12_000 } } })),
      await create(intake({ readings: { engineHours: { value: 100, reason: 'New engine' } } })),
      // One reading out of order refuses the other too.
      await create(
        intake({ readings: { mileage: { value: 13_000 }, engineHours: { value: 100 } } }),
      ),
    ];

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual(
      Array.from({ length: 3 }, () => [403, 'FORBIDDEN']),
    );
    expect(answers[0]?.json()).toMatchObject({ error: { message: /readings\.lower/ } });
    expectNothingKept(2);
  });

  it('takes one out of order with readings.lower and a reason, which it keeps', async () => {
    const owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });

    const noReason = await create(intake({ readings: { mileage: { value: 12_000 } } }), {
      headers: owner,
    });
    const blank = await create(
      intake({ readings: { mileage: { value: 12_000, reason: ' \u200b ' } } }),
      { headers: owner },
    );
    expect([noReason, blank].map((response) => [response.statusCode, errorCode(response)])).toEqual(
      [
        [422, 'REASON_REQUIRED'],
        [422, 'REASON_REQUIRED'],
      ],
    );
    expectNothingKept(2);

    const saved = await create(
      intake({ readings: { mileage: { value: 12_000, reason: 'Odometer replaced' } } }),
      { headers: owner },
    );

    expect(saved.statusCode).toBe(201);
    const order = workOrder.parse(saved.json());
    expect(order.readings).toMatchObject([{ value: 12_000, reason: 'Odometer replaced' }]);
    expect(changesIn(auditOf(order.readings[0]?.id ?? '')[0])).toMatchObject({
      has_reason: [null, true],
    });
  });

  it('keeps no reason for a reading in order', async () => {
    const order = await created({
      readings: { mileage: { value: 12_345, reason: 'Checked twice' } },
    });

    expect(order.readings).toMatchObject([{ value: 12_345, reason: null }]);
  });
});

describe('a retried create (criterion 8, spec §15 case 5)', () => {
  it('answers with the order it made: one order, one number, one reading', async () => {
    const key = newKey();
    const sent = intake({ complaint: 'Noise', readings: { mileage: { value: 12_345 } } });

    const first = await create(sent, { key });
    const again = await create(sent, { key });

    expect([first.statusCode, again.statusCode]).toEqual([201, 201]);
    expect(again.json()).toEqual(first.json());
    expect([count('work_orders'), lastNumber(), count('vehicle_readings')]).toEqual([1, 1, 1]);
    // operations keeps the order's id only.
    const stored = api.db.prepare<[], { result: string }>('SELECT result FROM operations').all();
    expect(stored.map((row) => JSON.parse(row.result) as unknown)).toEqual([
      { id: workOrder.parse(first.json()).id },
    ]);
  });

  it('answers with the card as it is now, and refuses the key for another request', async () => {
    const key = newKey();
    const order = workOrder.parse((await create(intake(), { key })).json());
    const edited = await api.app.inject({
      method: 'PATCH',
      url: `/api/v1/work-orders/${order.id}`,
      headers: receptionist,
      payload: { version: 1, complaint: 'Noise from the engine' },
    });
    expect(edited.statusCode).toBe(200);

    const again = await create(intake(), { key });
    const reused = await create(intake({ type: 'tuning' }), { key });

    expect(workOrder.parse(again.json())).toMatchObject({
      id: order.id,
      version: 2,
      complaint: 'Noise from the engine',
    });
    expect([reused.statusCode, errorCode(reused)]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
    expect(count('work_orders')).toBe(1);
  });
});

describe('the due date (WO-004)', () => {
  it('refuses one that is not a day of the calendar, and keeps nothing for the key', async () => {
    const key = newKey();

    const answers = [
      await create(intake({ dueOn: '2027-02-30' }), { key }),
      await create(intake({ dueOn: '2027-20-01' }), { key }),
      await create(intake({ dueOn: '2027-02-29' }), { key }),
    ];

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual(
      Array.from({ length: 3 }, () => [400, 'VALIDATION_FAILED']),
    );
    expect(answers[0]?.json()).toMatchObject({ error: { message: /dueOn/ } });
    expectNothingKept();
    const leapDay = await create(intake({ dueOn: '2028-02-29' }), { key });
    expect(workOrder.parse(leapDay.json()).dueOn).toBe('2028-02-29');
  });
});

describe('assignees at creation (WO-007)', () => {
  it('need work_orders.assign, checked before the client and the vehicle', async () => {
    const clerk = await signedInAs(api, {
      login: 'clerk',
      permissions: ['work_orders.read', 'work_orders.create'],
    });
    const me = userId('clerk');

    const answers = [
      await create(intake({ responsibleId: me }), { headers: clerk }),
      await create(intake({ performerIds: [me] }), { headers: clerk }),
      await create(intake({ clientId: 'no-such-client', responsibleId: me }), { headers: clerk }),
    ];

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual(
      Array.from({ length: 3 }, () => [403, 'FORBIDDEN']),
    );
    expect(answers[0]?.json()).toMatchObject({ error: { message: /work_orders\.assign/ } });
    expectNothingKept();
    // Naming none needs no more than creating.
    const none = await create(intake({ responsibleId: null, performerIds: [] }), {
      headers: clerk,
    });
    expect(workOrder.parse(none.json())).toMatchObject({ responsible: null, performers: [] });
  });

  it('assigns the responsible person and the performers, a finance user included, and records who and when', async () => {
    expect(presetPermissions('finance')).not.toContain('work_orders.read');
    const anna = await addUser(api.db, api.workshopId, { login: 'anna', presets: ['mechanic'] });
    const finance = await addUser(api.db, api.workshopId, {
      login: 'finance',
      presets: ['finance'],
    });
    const me = userId('receptionist');

    const order = await created({ responsibleId: anna, performerIds: [finance, anna, finance] });

    expect(order.responsible).toEqual({ id: anna, name: 'anna', active: true });
    expect(order.performers).toEqual([
      { id: anna, name: 'anna', active: true },
      { id: finance, name: 'finance', active: true },
    ]);
    expect(
      api.db
        .prepare<[string], { entry: string }>(
          `SELECT type || ':' || user_id || ':' || assigned_by || ':' || assigned_at AS entry
           FROM work_order_assignments WHERE work_order_id = ? ORDER BY entry`,
        )
        .all(order.id)
        .map(({ entry }) => entry),
    ).toEqual(
      [
        `performer:${anna}:${me}:${TEST_NOW}`,
        `performer:${finance}:${me}:${TEST_NOW}`,
        `responsible:${anna}:${me}:${TEST_NOW}`,
      ].sort(),
    );
    expect(JSON.parse(auditOf(order.id)[0]?.changes ?? 'null')).toMatchObject({
      responsible_id: [null, anna],
      performer_ids: [null, [anna, finance].sort()],
    });
  });

  it('refuses, as ASSIGNEE_NOT_ALLOWED, a deactivated user, one who does not see work orders, one of another workshop, and no one, and keeps nothing', async () => {
    const otherWorkshop = addWorkshop(api.db, 'Other workshop');
    const refused = [
      await addUser(api.db, api.workshopId, {
        login: 'gone',
        presets: ['mechanic'],
        status: 'deactivated',
      }),
      await addUser(api.db, api.workshopId, { login: 'seller', presets: ['seller'] }),
      await addUser(api.db, otherWorkshop, { login: 'stranger', presets: ['mechanic'] }),
      'no-such-user',
    ];
    const answers = [];
    for (const user of refused) {
      answers.push(await create(intake({ responsibleId: user })));
      answers.push(await create(intake({ performerIds: [userId('receptionist'), user] })));
    }

    expect(answers.map((response) => [response.statusCode, errorCode(response)])).toEqual(
      Array.from({ length: 8 }, () => [422, 'ASSIGNEE_NOT_ALLOWED']),
    );
    expectNothingKept();
    expect(count('work_order_assignments')).toBe(0);
  });
});
