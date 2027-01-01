import { API_VERSION, MIN_APP_VERSION_CODE, metaResponse } from '@motoservice/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { SERVER_VERSION_HEADER } from '../../app.ts';
import { buildTestApi, TEST_APP, TEST_PAIRING, TEST_SERVER_VERSION } from '../../testing.ts';

const { app } = await buildTestApi();
afterAll(() => app.close());

describe('GET /api/v1/meta', () => {
  it('reports the release, the supported app versions and the CA without authentication', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/meta' });

    expect(response.statusCode).toBe(200);
    expect(metaResponse.parse(response.json())).toEqual({
      serverVersion: TEST_SERVER_VERSION,
      apiVersion: API_VERSION,
      minAppVersionCode: MIN_APP_VERSION_CODE,
      latestAppVersionCode: TEST_APP.versionCode,
      latestAppVersionName: TEST_APP.versionName,
      latestAppSha256: TEST_APP.sha256,
      caFingerprint: TEST_PAIRING.caFingerprint,
    });
    expect(response.headers[SERVER_VERSION_HEADER]).toBe(TEST_SERVER_VERSION);
  });

  it('leaves the CA out until the server listens', async () => {
    const starting = await buildTestApi({ pairing: () => undefined });

    const response = await starting.app.inject({ method: 'GET', url: '/api/v1/meta' });
    await starting.app.close();

    expect(metaResponse.parse(response.json()).caFingerprint).toBeUndefined();
  });
});
