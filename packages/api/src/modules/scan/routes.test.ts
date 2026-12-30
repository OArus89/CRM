import { errorResponse, scanResolveResponse } from '@motoservice/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildTestApi, signedInAs } from '../../testing.ts';

const api = await buildTestApi();
const { app, routes } = api;
afterAll(() => app.close());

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

  it('tells a mechanic what kind of code it is; no records exist to match yet', async () => {
    const headers = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/scan/resolve',
      headers,
      payload: { code: 'MS1:work_order:7' },
    });

    expect(response.statusCode).toBe(200);
    expect(scanResolveResponse.parse(response.json())).toEqual({
      kind: 'workshop_label',
      matches: [],
    });
  });
});
