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

interface AuditRow {
  readonly action: string;
  readonly actor_id: string | null;
  readonly device_id: string | null;
  readonly entity_type: string;
  readonly entity_id: string;
  readonly changes: string | null;
}

function auditRows(): AuditRow[] {
  return api.db
    .prepare<[], AuditRow>(
      'SELECT action, actor_id, device_id, entity_type, entity_id, changes FROM audit_log ORDER BY at, id',
    )
    .all();
}

/** The id of the user with LOGIN. */
function userId(login: string): string {
  const row = api.db
    .prepare<[string], { id: string }>('SELECT id FROM users WHERE login = ?')
    .get(login);
  if (row === undefined) throw new Error(`No user ${login}`);
  return row.id;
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

  it("leaves another user's code for the same kind alone", async () => {
    const anna = await signedInAs(api, { login: 'anna', presets: ['owner'] });
    const theirs = await pairingCode('pc', anna);
    await pairingCode('pc');

    expect((await pair(theirs.code)).statusCode).toBe(200);
  });

  it('are refused, and none is kept, while the server is still starting', async () => {
    const starting = await buildTestApi({ pairing: () => undefined });
    try {
      const headers = await signedInAs(starting, { login: 'owner', presets: ['owner'] });

      const response = await starting.app.inject({
        method: 'POST',
        url: '/api/v1/devices/pairing-codes',
        headers,
        payload: { kind: 'pc' },
      });

      expect(response.statusCode).toBe(503);
      expect(starting.db.prepare('SELECT count(*) AS codes FROM pairing_codes').get()).toEqual({
        codes: 0,
      });
    } finally {
      await starting.app.close();
    }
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

  it('refuses a code whose user is deactivated, or may no longer pair devices', async () => {
    const anna = await signedInAs(api, { login: 'anna', presets: ['owner'] });
    const petr = await signedInAs(api, { login: 'petr', permissions: ['devices.manage'] });
    const fromAnna = await pairingCode('pc', anna);
    const fromPetr = await pairingCode('pc', petr);
    const kept = await pairingCode('pc');

    api.db.prepare("UPDATE users SET status = 'deactivated' WHERE login = 'anna'").run();
    api.db
      .prepare(
        "DELETE FROM user_permission_sets WHERE user_id = (SELECT id FROM users WHERE login = 'petr')",
      )
      .run();

    for (const code of [fromAnna.code, fromPetr.code]) {
      expect((await pair(code)).json()).toMatchObject({ error: { code: 'INVALID_PAIRING_CODE' } });
    }
    expect((await pair(kept.code)).statusCode).toBe(200);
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

  it('counts an IPv6 client by its /64, and an IPv4-mapped one by its IPv4 address (#60)', async () => {
    const { code } = await pairingCode('pc');
    // Each from another address of one /64, as privacy extensions hand them out.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const remoteAddress = `2001:db8:1:2::${(attempt + 1).toString(16)}`;
      expect((await pair('ZZZZ-ZZZZ', { remoteAddress })).statusCode).toBe(401);
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await pair('ZZZZ-ZZZZ', { remoteAddress: '::ffff:192.168.1.70' })).statusCode).toBe(
        401,
      );
    }

    const sameNetwork = await pair(code, { remoteAddress: '2001:db8:1:2:a:b:c:d' });
    const sameClientOverIpv4 = await pair(code, { remoteAddress: '192.168.1.70' });
    const otherNetwork = await pair(code, { name: 'Office', remoteAddress: '2001:db8:1:3::1' });

    expect(sameNetwork.statusCode).toBe(429);
    expect(sameClientOverIpv4.statusCode).toBe(429);
    expect(otherNetwork.statusCode).toBe(200);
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
    const anna = await addUser(api.db, api.workshopId, { login: 'anna', presets: ['mechanic'] });
    const phone = addDevice(api.db, api.workshopId, { kind: 'phone' });
    const token = openSession(api.db, {
      workshopId: api.workshopId,
      userId: anna,
      deviceId: phone.id,
    });
    const otherPhone = addDevice(api.db, api.workshopId, { kind: 'phone' });
    const otherToken = openSession(api.db, {
      workshopId: api.workshopId,
      userId: anna,
      deviceId: otherPhone.id,
    });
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
    // Her session on another phone goes on.
    const other = await api.app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: credentialHeaders(otherPhone, otherToken),
    });
    expect(other.statusCode).toBe(200);
  });

  it('ends the unused codes asked for from the device it revokes, and no others', async () => {
    const anna = await signedInAs(api, { login: 'anna', presets: ['owner'] });
    const fromHers = await pairingCode('pc', anna);
    const fromOurs = await pairingCode('phone');
    const hers = (await devices()).find(({ current }) => !current);

    expect((await revoke(hers?.id ?? '', 1)).statusCode).toBe(200);

    expect((await pair(fromHers.code)).json()).toMatchObject({
      error: { code: 'INVALID_PAIRING_CODE' },
    });
    expect((await pair(fromOurs.code, { kind: 'phone' })).statusCode).toBe(200);
  });

  it('changes nothing for a device revoked already, whatever version a retry sends', async () => {
    const phone = addDevice(api.db, api.workshopId, { kind: 'phone' });
    await revoke(phone.id, 1);
    api.clock.now += 1000;

    // As after a lost answer: the version read before revoking.
    const again = [await revoke(phone.id, 1), await revoke(phone.id, 2)];

    expect(again.map((response) => response.statusCode)).toEqual([200, 200]);
    for (const response of again) {
      expect(response.json<Device>()).toMatchObject({ revokedAt: TEST_NOW, version: 2 });
    }
  });

  it("refuses the caller's own device, a version read before a change, and an unknown one", async () => {
    const own = (await devices()).find(({ current }) => current);
    const phone = addDevice(api.db, api.workshopId, { kind: 'phone' });
    // Changed since it was read, as a rename will change it.
    api.db.prepare('UPDATE devices SET version = 2 WHERE id = ?').run(phone.id);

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

it('records codes given, devices paired and devices revoked in the audit log, never a code', async () => {
  const before = auditRows().length;
  const { code } = await pairingCode('phone');
  const { device } = (await pair(code, { kind: 'phone' })).json<PairResult>();
  await revoke(device.id, 1);

  const owner = userId('owner');
  const ownDevice = (await devices()).find(({ current }) => current)?.id;
  const rows = auditRows();
  expect(rows.slice(before)).toEqual([
    {
      action: 'device.pairing_code_issued',
      actor_id: owner,
      device_id: ownDevice,
      entity_type: 'pairing_code',
      entity_id: expect.any(String) as string,
      changes: JSON.stringify({ kind: [null, 'phone'] }),
    },
    // The user who showed the code let the device in.
    {
      action: 'device.paired',
      actor_id: owner,
      device_id: device.id,
      entity_type: 'device',
      entity_id: device.id,
      changes: null,
    },
    {
      action: 'device.revoked',
      actor_id: owner,
      device_id: ownDevice,
      entity_type: 'device',
      entity_id: device.id,
      changes: null,
    },
  ]);
  const logged = JSON.stringify(rows);
  expect(logged).not.toContain(code);
  expect(logged).not.toContain(code.replace('-', ''));
});
