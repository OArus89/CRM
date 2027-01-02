import { errorResponse, scanResolveResponse } from '@motoservice/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import {
  addClient,
  addVehicle,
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
    expect(await resolve('MS1:work_order:7')).toEqual({ kind: 'workshop_label', matches: [] });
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
