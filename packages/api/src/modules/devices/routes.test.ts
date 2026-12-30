import type { Device, DeviceList, PairingCode, PairResult } from '@motoservice/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addDevice,
  addUser,
  addWorkshop,
  credentialHeaders,
  openSession,
  signedInAs,
  TEST_NOW,
  TEST_PAIRING,
  TEST_PASSWORD,
  type TestApi,
  buildTestApi,
} from '../../testing.ts';

const TEN_MINUTES_MS = 10 * 60 * 1000;
const CODE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

let api: TestApi;
let owner: Record<string, string>;

beforeEach(async () => {
  api = await buildTestApi();
  owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });
});

afterEach(async () => {
  await api.app.close();
});

async function pairingCode(kind: 'pc' | 'phone', headers = owner): Promise<PairingCode> {
  const response = await api.app.inject({
    method: 'POST',
    url: '/api/v1/devices/pairing-codes',
    headers,
    payload: { kind },
  });
  expect(response.statusCode).toBe(200);
  return response.json<PairingCode>();
}

function pair(
  code: string,
  {
    kind = 'pc',
    name = 'Front desk',
    remoteAddress = '192.168.1.60',
  }: { kind?: 'pc' | 'phone'; name?: string; remoteAddress?: string } = {},
) {
  return api.app.inject({
    method: 'POST',
    url: '/api/v1/devices/pair',
    payload: { code, kind, name },
    remoteAddress,
  });
}

async function devices(headers = owner): Promise<Device[]> {
  const response = await api.app.inject({ method: 'GET', url: '/api/v1/devices', headers });
  expect(response.statusCode).toBe(200);
  return response.json<DeviceList>().devices;
}

function revoke(deviceId: string, version: number, headers = owner) {
  return api.app.inject({
    method: 'POST',
    url: `/api/v1/devices/${deviceId}/revoke`,
    headers,
    payload: { version },
  });
}

function auditActions(): string[] {
  return api.db
    .prepare<[], { action: string }>('SELECT action FROM audit_log ORDER BY at, id')
    .all()
    .map(({ action }) => action);
}

describe('pairing codes', () => {
  it('gives a code for a PC, with the bootstrap page and the CA it is to trust', async () => {
    const code = await pairingCode('pc');

    expect(code).toEqual({
      code: expect.stringMatching(CODE) as string,
      kind: 'pc',
      expiresAt: TEST_NOW + TEN_MINUTES_MS,
      bootstrapUrl: TEST_PAIRING.bootstrapUrl,
      caFingerprint: TEST_PAIRING.caFingerprint,
      qrText: null,
    });
  });

  it('puts a phone code in the pairing QR code', async () => {
    const code = await pairingCode('phone');

    expect(code.qrText).toBe(TEST_PAIRING.qrText(code.code));
  });

  it("replaces the user's unused code for the same kind, and only that one", async () => {
    const first = await pairingCode('pc');
    const phone = await pairingCode('phone');
    const second = await pairingCode('pc');

    expect((await pair(first.code)).json()).toMatchObject({
      error: { code: 'INVALID_PAIRING_CODE' },
    });
    expect((await pair(second.code)).statusCode).toBe(200);
    expect((await pair(phone.code, { kind: 'phone' })).statusCode).toBe(200);
  });

  it('needs devices.manage, as listing and revoking devices do', async () => {
    const mechanic = await signedInAs(api, { login: 'mechanic', presets: ['mechanic'] });

    const responses = await Promise.all([
      api.app.inject({
        method: 'POST',
        url: '/api/v1/devices/pairing-codes',
        headers: mechanic,
        payload: { kind: 'pc' },
      }),
      api.app.inject({ method: 'GET', url: '/api/v1/devices', headers: mechanic }),
      revoke('some-device', 1, mechanic),
    ]);

    expect(responses.map(({ statusCode }) => statusCode)).toEqual([403, 403, 403]);
  });
});

describe('pairing', () => {
  it('pairs a PC with its code, which works once: the credential comes as a cookie', async () => {
    const { code } = await pairingCode('pc');

    const response = await pair(code);

    expect(response.statusCode).toBe(200);
    const { device, credential } = response.json<PairResult>();
    expect(device).toMatchObject({ kind: 'pc', name: 'Front desk', current: true, version: 1 });
    expect(credential).toBeUndefined();
    const cookie = String(response.headers['set-cookie']);
    expect(cookie).toMatch(/^motoservice_device=[\w-]{43}; Path=\/; Max-Age=34560000; HttpOnly/);
    expect((await pair(code)).json()).toMatchObject({ error: { code: 'INVALID_PAIRING_CODE' } });

    // The PC is paired: its user signs in on it.
    await addUser(api.db, api.workshopId, { login: 'anna', presets: ['receptionist'] });
    const signIn = await api.app.inject({
      method: 'POST',
      url: '/api/v1/auth/sign-in',
      headers: { cookie: cookie.split(';')[0] ?? '' },
      payload: { login: 'anna', password: TEST_PASSWORD },
    });
    expect(signIn.statusCode).toBe(200);
  });

  it('pairs a phone with its code: the app gets the credential in the answer', async () => {
    const { code } = await pairingCode('phone');

    const response = await pair(code, { kind: 'phone', name: 'Mechanic phone' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['set-cookie']).toBeUndefined();
    const { device, credential } = response.json<PairResult>();
    expect(device).toMatchObject({ kind: 'phone', name: 'Mechanic phone', current: true });
    // Paired, not signed in: the server knows the device.
    const session = await api.app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: credentialHeaders({ id: device.id, credential: credential ?? '' }),
    });
    expect(session.json()).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });
  });

  it('reads a code in any case, without its hyphen, with the letters people mistake', async () => {
    const { code } = await pairingCode('pc');
    const typed = code.replace('-', '').toLowerCase().replaceAll('1', 'l').replaceAll('0', 'o');

    expect((await pair(typed)).statusCode).toBe(200);
  });

  it('keeps a code for the other kind of device for the right one', async () => {
    const phone = await pairingCode('phone');
    const pc = await pairingCode('pc');

    const responses = [await pair(phone.code), await pair(pc.code, { kind: 'phone' })];

    expect(responses.map((response) => [response.statusCode, response.json<unknown>()])).toEqual([
      [409, { error: { code: 'WRONG_DEVICE_KIND', message: 'The code pairs a phone' } }],
      [409, { error: { code: 'WRONG_DEVICE_KIND', message: 'The code pairs a pc' } }],
    ]);
    expect((await pair(phone.code, { kind: 'phone' })).statusCode).toBe(200);
    expect((await pair(pc.code)).statusCode).toBe(200);
  });

  it('refuses a code once ten minutes have passed', async () => {
    const { code } = await pairingCode('pc');
    api.clock.now += TEN_MINUTES_MS;

    expect((await pair(code)).json()).toMatchObject({ error: { code: 'INVALID_PAIRING_CODE' } });
  });

  it('stops an address after ten wrong codes for a while, and no other', async () => {
    const { code } = await pairingCode('pc');
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await pair('ZZZZ-ZZZZ')).statusCode).toBe(401);
    }

    const blocked = await pair(code);

    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBe('900');
    expect((await pair(code, { name: 'Office', remoteAddress: '192.168.1.61' })).statusCode).toBe(
      200,
    );
  });

  it('validates the name before anything else', async () => {
    const { code } = await pairingCode('pc');

    const response = await pair(code, { name: '   ' });

    expect(response.statusCode).toBe(400);
    expect((await pair(code)).statusCode).toBe(200);
  });
});

describe('the device list', () => {
  it('lists every device, the newest first, marking the one that asks', async () => {
    api.clock.now += 1000;
    const { code } = await pairingCode('phone');
    await pair(code, { kind: 'phone', name: 'Mechanic phone' });

    const list = await devices();

    expect(list.map(({ name, current }) => [name, current])).toEqual([
      ['Mechanic phone', false],
      [expect.any(String), true],
    ]);
  });
});

describe("another workshop's devices", () => {
  it('are neither listed nor revoked', async () => {
    const other = addWorkshop(api.db, 'Other workshop');
    const theirs = addDevice(api.db, other, { kind: 'phone' });

    const list = await devices();
    const response = await revoke(theirs.id, 1);

    expect(list.map(({ id }) => id)).not.toContain(theirs.id);
    expect(response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    const row = api.db
      .prepare<[string], { revoked_at: number | null }>(
        'SELECT revoked_at FROM devices WHERE id = ?',
      )
      .get(theirs.id);
    expect(row?.revoked_at).toBeNull();
  });
});

describe('revoking', () => {
  it('revokes a device and ends its sessions at once: it is refused from then on', async () => {
    const userId = await addUser(api.db, api.workshopId, { login: 'anna', presets: ['mechanic'] });
    const phone = addDevice(api.db, api.workshopId, { kind: 'phone' });
    const token = openSession(api.db, { workshopId: api.workshopId, userId, deviceId: phone.id });
    api.clock.now += 5000;

    const response = await revoke(phone.id, 1);

    expect(response.statusCode).toBe(200);
    expect(response.json<Device>()).toMatchObject({
      id: phone.id,
      revokedAt: TEST_NOW + 5000,
      version: 2,
      current: false,
    });
    const refused = await api.app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: credentialHeaders(phone, token),
    });
    expect(refused.json()).toMatchObject({ error: { code: 'DEVICE_NOT_PAIRED' } });
    const ended = api.db
      .prepare<[string], { ended_at: number | null }>(
        'SELECT ended_at FROM sessions WHERE device_id = ?',
      )
      .get(phone.id);
    expect(ended?.ended_at).toBe(TEST_NOW + 5000);
  });

  it('changes nothing for a device revoked already, at its new version', async () => {
    const phone = addDevice(api.db, api.workshopId, { kind: 'phone' });
    await revoke(phone.id, 1);

    const again = await revoke(phone.id, 2);

    expect(again.statusCode).toBe(200);
    expect(again.json<Device>()).toMatchObject({ revokedAt: TEST_NOW, version: 2 });
  });

  it("refuses the caller's own device, a version read before a change, and an unknown one", async () => {
    const own = (await devices()).find(({ current }) => current);
    const phone = addDevice(api.db, api.workshopId, { kind: 'phone' });
    await revoke(phone.id, 1);

    const responses = await Promise.all([
      revoke(own?.id ?? '', 1),
      revoke(phone.id, 1),
      revoke('no-such-device', 1),
    ]);

    expect(
      responses.map((response) => [
        response.statusCode,
        response.json<{ error: { code: string } }>().error.code,
      ]),
    ).toEqual([
      [409, 'OWN_DEVICE'],
      [409, 'CONFLICT'],
      [404, 'NOT_FOUND'],
    ]);
  });
});

it('records codes given, devices paired and devices revoked in the audit log', async () => {
  const before = auditActions().length;
  const { code } = await pairingCode('phone');
  const { device } = (await pair(code, { kind: 'phone' })).json<PairResult>();
  await revoke(device.id, 1);

  expect(auditActions().slice(before)).toEqual([
    'device.pairing_code_issued',
    'device.paired',
    'device.revoked',
  ]);
});
