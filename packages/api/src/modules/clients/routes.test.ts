import { errorResponse } from '@motoservice/contracts';
import { ormOf, schema } from '@motoservice/db';
import { afterAll, describe, expect, it } from 'vitest';
import {
  addClient,
  addReading,
  addUser,
  addVehicle,
  buildTestApi,
  signedInAs,
} from '../../testing.ts';

const api = await buildTestApi();
const { app } = api;
afterAll(() => app.close());

// The contracts of #110: the server issues (#111, #112) replace the stubs and these tests.
describe('the routes of clients and vehicles', () => {
  it('answer NOT_IMPLEMENTED until their use cases land', async () => {
    const headers = await signedInAs(api, { login: 'receptionist', presets: ['receptionist'] });

    const response = await app.inject({ method: 'GET', url: '/api/v1/clients', headers });

    expect(response.statusCode).toBe(501);
    expect(errorResponse.parse(response.json()).error.code).toBe('NOT_IMPLEMENTED');
  });

  it('refuse a create without an Idempotency-Key', async () => {
    const headers = await signedInAs(api, { login: 'front', presets: ['receptionist'] });

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/clients',
      headers,
      payload: { type: 'individual', name: 'Test Client' },
    });

    expect(response.statusCode).toBe(400);
    expect(errorResponse.parse(response.json()).error.code).toBe('VALIDATION_FAILED');
  });
});

describe('the test factories', () => {
  it('add a client, a vehicle and a reading with the keys the server computes', async () => {
    const authorId = await addUser(api.db, api.workshopId, { login: 'author' });
    const clientId = addClient(api.db, api.workshopId, {
      name: '  Test   Client ',
      phone: '8 (926) 123-45-67',
    });
    const vehicleId = addVehicle(api.db, api.workshopId, clientId, {
      vin: 'jh2 pc40a0xm000001',
      registration: '1234 ab 77',
    });
    addReading(api.db, api.workshopId, vehicleId, authorId, {
      value: 12_345,
      takenOn: '2026-12-01',
    });
    const orm = ormOf(api.db);

    expect(orm.select().from(schema.clients).all()).toContainEqual(
      expect.objectContaining({ id: clientId, nameKey: 'test client', phoneKey: '79261234567' }),
    );
    expect(orm.select().from(schema.vehicles).all()).toContainEqual(
      expect.objectContaining({
        id: vehicleId,
        titleKey: 'honda cb500x',
        vin: 'JH2 PC40A0XM000001',
        vinKey: 'JH2PC40A0XM000001',
      }),
    );
    expect(orm.select().from(schema.vehicleReadings).all()).toContainEqual(
      expect.objectContaining({ vehicleId, type: 'mileage', value: 12_345, unit: 'km' }),
    );
  });
});
