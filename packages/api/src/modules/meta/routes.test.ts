import { API_VERSION, MIN_APP_VERSION_CODE, metaResponse } from '@motoservice/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { SERVER_VERSION_HEADER } from '../../app.ts';
import { buildTestApi, TEST_APP, TEST_SERVER_VERSION } from '../../test-app.ts';

const { app } = await buildTestApi();
afterAll(() => app.close());

describe('GET /api/v1/meta', () => {
  it('reports the release and the supported app versions without authentication', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/meta' });

    expect(response.statusCode).toBe(200);
    expect(metaResponse.parse(response.json())).toEqual({
      serverVersion: TEST_SERVER_VERSION,
      apiVersion: API_VERSION,
      minAppVersionCode: MIN_APP_VERSION_CODE,
      latestAppVersionCode: TEST_APP.versionCode,
      latestAppVersionName: TEST_APP.versionName,
      latestAppSha256: TEST_APP.sha256,
    });
    expect(response.headers[SERVER_VERSION_HEADER]).toBe(TEST_SERVER_VERSION);
  });
});
