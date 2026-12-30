import { errorResponse } from '@motoservice/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildTestApi } from '../../test-app.ts';

const { app, routes } = await buildTestApi();
afterAll(() => app.close());

describe('POST /api/v1/scan/resolve', () => {
  it('needs the scan.resolve permission', () => {
    expect(routes).toContainEqual({
      method: 'POST',
      url: '/api/v1/scan/resolve',
      access: { requires: ['scan.resolve'] },
    });
  });

  it('turns every caller away until sign-in exists', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/scan/resolve',
      payload: { code: 'MS1:work_order:7' },
    });

    expect(response.statusCode).toBe(401);
    expect(errorResponse.parse(response.json()).error.code).toBe('UNAUTHENTICATED');
  });
});
