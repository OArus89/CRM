import { errorResponse } from '@motoservice/contracts';
import { ormOf, schema } from '@motoservice/db';
import { SERVICE_PRICE_MAX } from '@motoservice/domain';
import { afterAll, describe, expect, it } from 'vitest';
import { addService, buildTestApi, signedInAs } from '../../testing.ts';

const api = await buildTestApi();
const { app } = api;
afterAll(() => app.close());

/** The owner, who holds every permission on services. */
const owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });

/** A service to name in the paths of edits. */
const serviceId = addService(api.db, api.workshopId, { name: 'Oil change' });

function code(response: { json: () => unknown }): string {
  return errorResponse.parse(response.json()).error.code;
}

function create(
  payload: Record<string, unknown>,
  headers: Record<string, string> = { 'idempotency-key': 'test-key' },
) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/services',
    headers: { ...owner, ...headers },
    payload,
  });
}

function edit(payload: Record<string, unknown>) {
  return app.inject({
    method: 'PATCH',
    url: `/api/v1/services/${serviceId}`,
    headers: owner,
    payload,
  });
}

// The contracts of #127: the server issue (#128) replaces the stubs and these tests.
describe('the routes of services', () => {
  it('answer NOT_IMPLEMENTED until their use cases land, once a request passes its schema', async () => {
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });

    for (const response of [
      await app.inject({ method: 'GET', url: '/api/v1/services', headers: mechanic }),
      await app.inject({ method: 'GET', url: '/api/v1/services/categories', headers: mechanic }),
      // A price of 0 is one agreed for each order.
      await create({ name: 'Diagnostics', price: 0, unit: 'service' }),
      // Null or a blank string clears the category and the description.
      await edit({ version: 1, category: null, description: '' }),
      await edit({ version: 1, category: '  ', price: SERVICE_PRICE_MAX, unit: 'hour' }),
    ]) {
      expect(response.statusCode).toBe(501);
      expect(code(response)).toBe('NOT_IMPLEMENTED');
    }
  });

  it('refuse a create without an Idempotency-Key', async () => {
    const response = await create({ name: 'Diagnostics', price: 0, unit: 'service' }, {});

    expect(response.statusCode).toBe(400);
    expect(code(response)).toBe('VALIDATION_FAILED');
  });

  it('refuse a price that is negative, not whole, too high or not a number, and an unknown unit', async () => {
    const valid = { name: 'Diagnostics', price: 150_000, unit: 'service' };

    for (const payload of [
      { ...valid, price: -1 },
      { ...valid, price: 1500.5 },
      { ...valid, price: SERVICE_PRICE_MAX + 1 },
      { ...valid, price: '1500' },
      { ...valid, unit: 'litre' },
    ]) {
      const response = await create(payload);
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
      expect(code(response)).toBe('VALIDATION_FAILED');
    }
  });

  it('need a name, a price and a unit, which an edit never clears', async () => {
    for (const response of [
      await create({ price: 0, unit: 'service' }),
      await create({ name: '   ', price: 0, unit: 'service' }),
      await create({ name: 'Diagnostics', unit: 'service' }),
      await create({ name: 'Diagnostics', price: 0 }),
      await edit({ version: 1, name: null }),
      await edit({ version: 1, name: ' ' }),
      await edit({ version: 1, price: null }),
      await edit({ version: 1, unit: null }),
      await edit({ name: 'Diagnostics' }),
    ]) {
      expect(response.statusCode).toBe(400);
      expect(code(response)).toBe('VALIDATION_FAILED');
    }
  });

  it('refuse a blank category to list: the services without one show with no filter', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/services',
      query: { category: '  ' },
      headers: owner,
    });

    expect(response.statusCode).toBe(400);
    expect(code(response)).toBe('VALIDATION_FAILED');
  });
});

describe('the test factories', () => {
  it('add a service with the keys the server computes, and a name of its own unless given', () => {
    const named = addService(api.db, api.workshopId, {
      name: ' Chain\u200b  Replacement ',
      category: ' Engine ',
      price: 250_000,
      unit: 'hour',
    });
    const first = addService(api.db, api.workshopId, { category: '   ' });
    const second = addService(api.db, api.workshopId);
    const rows = ormOf(api.db).select().from(schema.services).all();

    expect(rows).toContainEqual(
      expect.objectContaining({
        id: named,
        // One line, without what shows as nothing: spacing stays as typed, and only keys fold it.
        name: 'Chain  Replacement',
        nameKey: 'chain replacement',
        category: 'Engine',
        categoryKey: 'engine',
        price: 250_000,
        unit: 'hour',
        archivedAt: null,
        version: 1,
      }),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({ id: first, category: null, categoryKey: '', unit: 'service' }),
    );
    const names = rows.filter((row) => [first, second].includes(row.id)).map((row) => row.nameKey);
    expect(new Set(names).size).toBe(2);
  });
});
