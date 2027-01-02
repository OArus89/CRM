import { errorResponse, scanResolveResponse } from '@motoservice/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import {
  addClient,
  addUser,
  addVehicle,
  addWorkOrder,
  addWorkshop,
  buildTestApi,
  signedInAs,
  TEST_NOW,
} from '../../testing.ts';

const api = await buildTestApi();
const { app, db, routes, workshopId } = api;
afterAll(() => app.close());

const clientId = addClient(db, workshopId);
const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });
/** The owner, who creates the test work orders. */
const ownerId = await addUser(db, workshopId, { login: 'scan-owner', presets: ['owner'] });

async function resolve(code: string, headers = mechanic) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/scan/resolve',
    headers,
    payload: { code },
  });
  expect(response.statusCode).toBe(200);
  return scanResolveResponse.parse(response.json());
}

describe('POST /api/v1/scan/resolve', () => {
  it('needs the scan.resolve permission', () => {
    expect(routes).toContainEqual({
      method: 'POST',
      url: '/api/v1/scan/resolve',
      access: { requires: ['scan.resolve'] },
    });
  });

  it('turns away a device that is not paired', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/scan/resolve',
      payload: { code: 'MS1:work_order:7' },
    });

    expect(response.statusCode).toBe(401);
    expect(errorResponse.parse(response.json()).error.code).toBe('DEVICE_NOT_PAIRED');
  });

  it('tells what kind of code it is; a label of records not built yet matches nothing', async () => {
    expect(await resolve('MS1:storage_location:7')).toEqual({
      kind: 'workshop_label',
      matches: [],
    });
  });
});

describe('scanning a work order (docs/modules/work-orders.md, criteria 21, 32 and 33)', () => {
  const mechanicId = (() => {
    const row = db
      .prepare<[], { id: string }>("SELECT id FROM users WHERE login = 'mechanic'")
      .get();
    if (row === undefined) throw new Error('No mechanic');
    return row.id;
  })();
  /** An order of a vehicle of its own, created by the owner. */
  const addOrder = (order: { status?: 'closed' | 'cancelled'; performerIds?: string[] } = {}) =>
    addWorkOrder(db, workshopId, {
      clientId,
      vehicleId: addVehicle(db, workshopId, clientId),
      createdBy: ownerId,
      ...order,
    });

  it('opens the order its label names, in any status and whatever the case of its letters', async () => {
    const assigned = addOrder({ performerIds: [mechanicId] });
    const number = db
      .prepare<[string], { number: number }>('SELECT number FROM work_orders WHERE id = ?')
      .get(assigned)?.number;
    const match = { entity: 'work_order', id: assigned, title: String(number) };

    expect(await resolve(`MS1:work_order:${assigned}`)).toEqual({
      kind: 'workshop_label',
      matches: [match],
    });
    expect(await resolve(`ms1:WORK_ORDER:${assigned.toUpperCase()}`)).toEqual({
      kind: 'workshop_label',
      matches: [match],
    });
    const owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });
    const closed = addOrder({ status: 'closed' });
    const cancelled = addOrder({ status: 'cancelled' });
    expect((await resolve(`MS1:work_order:${closed}`, owner)).matches).toMatchObject([
      { entity: 'work_order', id: closed },
    ]);
    expect((await resolve(`MS1:work_order:${cancelled}`, owner)).matches).toMatchObject([
      { entity: 'work_order', id: cancelled },
    ]);
  });

  it('opens, for a mechanic, the history of a vehicle with an open order assigned to them', async () => {
    const vehicleId = addVehicle(db, workshopId, clientId);
    const history = addWorkOrder(db, workshopId, {
      clientId,
      vehicleId,
      createdBy: ownerId,
      status: 'closed',
    });
    addWorkOrder(db, workshopId, {
      clientId,
      vehicleId,
      createdBy: ownerId,
      performerIds: [mechanicId],
    });

    expect((await resolve(`MS1:work_order:${history}`)).matches).toMatchObject([
      { entity: 'work_order', id: history },
    ]);
  });

  it("matches no order outside the caller's scope, of another workshop, or none", async () => {
    const notTheirs = addOrder();
    const otherWorkshop = addWorkshop(db, 'Other workshop');
    const theirClient = addClient(db, otherWorkshop);
    const theirs = addWorkOrder(db, otherWorkshop, {
      clientId: theirClient,
      vehicleId: addVehicle(db, otherWorkshop, theirClient),
      createdBy: await addUser(db, otherWorkshop, { login: 'someone' }),
    });
    const owner = await signedInAs(api, { login: 'other-owner', presets: ['owner'] });

    expect((await resolve(`MS1:work_order:${notTheirs}`)).matches).toEqual([]);
    expect((await resolve(`MS1:work_order:${theirs}`, owner)).matches).toEqual([]);
    expect((await resolve('MS1:work_order:no-such-order', owner)).matches).toEqual([]);
  });

  it('matches no order for a caller without work_orders.read', async () => {
    const orderId = addOrder();
    const headers = await signedInAs(api, {
      login: 'order-scanner',
      permissions: ['scan.resolve', 'vehicles.read'],
    });

    expect(await resolve(`MS1:work_order:${orderId}`, headers)).toEqual({
      kind: 'workshop_label',
      matches: [],
    });
  });
});

describe('scanning a vehicle (docs/modules/vehicles.md, criterion 10)', () => {
  it('finds a vehicle by its VIN, in any case, with its make, model and year', async () => {
    const vehicleId = addVehicle(db, workshopId, clientId, {
      model: 'CB500X',
      year: 2021,
      vin: 'JH2PC40A0XM000001',
    });
    const match = { entity: 'vehicle', id: vehicleId, title: 'Honda CB500X 2021' };

    expect(await resolve('JH2PC40A0XM000001')).toEqual({ kind: 'vin', matches: [match] });
    expect(await resolve(' jh2pc40a0xm000001 ')).toEqual({ kind: 'vin', matches: [match] });
  });

  it('finds a vehicle by a 12-character frame number, which comes as a barcode', async () => {
    const vehicleId = addVehicle(db, workshopId, clientId, {
      make: 'Yamaha',
      model: null,
      vin: 'JYA-3GM001234',
    });

    expect(await resolve('JYA3GM001234')).toEqual({
      kind: 'barcode',
      matches: [{ entity: 'vehicle', id: vehicleId, title: 'Yamaha' }],
    });
  });

  it('lists every vehicle with a VIN, and none for a VIN nobody has', async () => {
    const first = addVehicle(db, workshopId, clientId, { vin: 'JH2PC40A0XM000002' });
    const second = addVehicle(db, workshopId, clientId, { vin: 'JH2 PC40A0 XM000002' });

    const shared = await resolve('JH2PC40A0XM000002');
    const unknown = await resolve('JH2PC40A0XM000099');

    expect(shared.matches.map(({ id }) => id)).toEqual([first, second]);
    expect(unknown).toEqual({ kind: 'vin', matches: [] });
  });

  it('opens the vehicle a workshop label names, whatever the case of its letters', async () => {
    const vehicleId = addVehicle(db, workshopId, clientId, { model: null, year: 2019 });
    const match = { entity: 'vehicle', id: vehicleId, title: 'Honda 2019' };

    expect(await resolve(`MS1:vehicle:${vehicleId}`)).toEqual({
      kind: 'workshop_label',
      matches: [match],
    });
    expect(await resolve(`ms1:VEHICLE:${vehicleId.toUpperCase()}`)).toEqual({
      kind: 'workshop_label',
      matches: [match],
    });
    expect((await resolve('MS1:vehicle:no-such-vehicle')).matches).toEqual([]);
  });

  it("leaves out archived vehicles and another workshop's", async () => {
    const archived = addVehicle(db, workshopId, clientId, {
      vin: 'JH2PC40A0XM000003',
      archivedAt: TEST_NOW,
    });
    const otherWorkshop = addWorkshop(db, 'Other workshop');
    const theirs = addVehicle(db, otherWorkshop, addClient(db, otherWorkshop), {
      vin: 'JH2PC40A0XM000004',
    });

    const answers = await Promise.all(
      [
        'JH2PC40A0XM000003',
        `MS1:vehicle:${archived}`,
        'JH2PC40A0XM000004',
        `MS1:vehicle:${theirs}`,
      ].map(async (code) => (await resolve(code)).matches),
    );

    expect(answers).toEqual([[], [], [], []]);
  });

  it('matches no vehicle for a caller without vehicles.read', async () => {
    const vehicleId = addVehicle(db, workshopId, clientId, { vin: 'JH2PC40A0XM000005' });
    const headers = await signedInAs(api, { login: 'scanner', permissions: ['scan.resolve'] });

    expect(await resolve('JH2PC40A0XM000005', headers)).toEqual({ kind: 'vin', matches: [] });
    expect(await resolve(`MS1:vehicle:${vehicleId}`, headers)).toEqual({
      kind: 'workshop_label',
      matches: [],
    });
  });
});
