import { deviceList, errorResponse, session, signInResult } from '@motoservice/contracts';
import { ormOf, schema } from '@motoservice/db';
import { PERMISSIONS, presetPermissions } from '@motoservice/domain';
import { afterAll, describe, expect, it } from 'vitest';
import {
  addDevice,
  addUser,
  buildTestApi,
  credentialHeaders,
  signedInAs,
  TEST_PASSWORD,
  type TestDevice,
} from '../../testing.ts';

const api = await buildTestApi();
const { app, db, workshopId } = api;
afterAll(() => app.close());

await addUser(db, workshopId, { login: 'Petr', presets: ['receptionist'] });

const signIn = (
  headers: Record<string, string>,
  body: { login: string; password: string },
  remoteAddress = '192.168.1.50',
) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/auth/sign-in',
    headers,
    payload: body,
    remoteAddress,
  });

const errorCode = (response: { json: () => unknown }) =>
  errorResponse.parse(response.json()).error.code;

const cookieHeader = (device: TestDevice) => ({
  cookie: `motoservice_device=${device.credential}`,
});

/** The session token in a sign-in's Set-Cookie. */
const sessionCookie = (response: { headers: Record<string, unknown> }) =>
  /^motoservice_session=([\w-]+)/.exec(String(response.headers['set-cookie']))?.[1] ?? '';

/** The device credential in a sign-in's Set-Cookie. */
const deviceCookie = (response: { headers: Record<string, unknown> }) =>
  /motoservice_device=([\w-]+)/.exec(String(response.headers['set-cookie']))?.[1] ?? '';

const CHROME_ON_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

const devicesCount = () => ormOf(db).select().from(schema.devices).all().length;

// Each sign-in hashes a password, slow on purpose, and the tests of the attempt limits sign in over
// twenty times: alongside the rest of the workspace's tests, the default 5 s is too little.
describe('POST /api/v1/auth/sign-in', { timeout: 30_000 }, () => {
  it('gives the app its session token in the body', async () => {
    const device = addDevice(db, workshopId, { kind: 'phone' });

    const response = await signIn(credentialHeaders(device), {
      login: 'PETR',
      password: TEST_PASSWORD,
    });

    expect(response.statusCode).toBe(200);
    const result = signInResult.parse(response.json());
    expect(result).toMatchObject({
      user: { login: 'petr', displayName: 'Petr' },
      permissions: [...presetPermissions('receptionist')].sort(),
    });
    expect(response.headers['set-cookie']).toBeUndefined();

    const check = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: credentialHeaders(device, result.token),
    });
    expect(session.parse(check.json())).toMatchObject({
      user: { login: 'petr' },
      // The workshop's time zone, in which a client shows its times, its currency, in which it
      // shows amounts, and its print details, none until the owner sets them.
      workshop: {
        name: 'Test workshop',
        timezone: 'Europe/Moscow',
        currency: 'RUB',
        printDetails: null,
      },
    });
  });

  it("gives a browser a cookie its scripts can't read, and no token in the body", async () => {
    const device = addDevice(db, workshopId);

    const response = await signIn(cookieHeader(device), { login: 'petr', password: TEST_PASSWORD });

    expect(response.statusCode).toBe(200);
    expect(signInResult.parse(response.json()).token).toBeUndefined();
    // And the device cookie again, since a browser keeps a cookie at most 400 days.
    expect(response.headers['set-cookie']).toEqual([
      expect.stringMatching(
        /^motoservice_session=[\w-]{43}; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict$/,
      ),
      `motoservice_device=${device.credential}; Path=/; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict`,
    ]);

    const token = sessionCookie(response);
    const check = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: { cookie: `motoservice_device=${device.credential}; motoservice_session=${token}` },
    });
    expect(check.statusCode).toBe(200);
  });

  it('pairs a browser that is not paired as a PC, named by its browser and system', async () => {
    const response = await signIn(
      { 'user-agent': CHROME_ON_WINDOWS },
      { login: 'petr', password: TEST_PASSWORD },
    );

    expect(response.statusCode).toBe(200);
    expect(signInResult.parse(response.json()).token).toBeUndefined();
    expect(response.headers['set-cookie']).toEqual([
      expect.stringMatching(
        /^motoservice_session=[\w-]{43}; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict$/,
      ),
      expect.stringMatching(
        /^motoservice_device=[\w-]{43}; Path=\/; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict$/,
      ),
    ]);
    const cookie = `motoservice_device=${deviceCookie(response)}; motoservice_session=${sessionCookie(response)}`;
    const check = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: { cookie },
    });
    expect(check.statusCode).toBe(200);
    const owner = await signedInAs(api, { login: 'lister', presets: ['owner'] });
    const listed = await app.inject({ method: 'GET', url: '/api/v1/devices', headers: owner });
    expect(deviceList.parse(listed.json()).devices).toContainEqual(
      expect.objectContaining({ kind: 'pc', name: 'Chrome · Windows', revokedAt: null }),
    );
  });

  it('pairs again a browser whose device was revoked, with a new credential', async () => {
    const device = addDevice(db, workshopId, { revokedAt: api.clock.now });

    const response = await signIn(cookieHeader(device), { login: 'petr', password: TEST_PASSWORD });

    expect(response.statusCode).toBe(200);
    expect(deviceCookie(response)).not.toBe('');
    expect(deviceCookie(response)).not.toBe(device.credential);
  });

  it('pairs nothing when the password is wrong', async () => {
    const before = devicesCount();

    const response = await signIn({}, { login: 'petr', password: 'wrong' });

    expect(response.statusCode).toBe(401);
    expect(errorCode(response)).toBe('INVALID_CREDENTIALS');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(devicesCount()).toBe(before);
  });

  it("needs the app's phone to be paired with the owner's code", async () => {
    const revoked = addDevice(db, workshopId, { kind: 'phone', revokedAt: api.clock.now });
    const before = devicesCount();

    const response = await signIn(credentialHeaders(revoked), {
      login: 'petr',
      password: TEST_PASSWORD,
    });

    expect(response.statusCode).toBe(401);
    expect(errorCode(response)).toBe('DEVICE_NOT_PAIRED');
    expect(devicesCount()).toBe(before);
  });

  it('stops browsers that are not paired by their address, after twenty failures', async () => {
    const failures = [];
    for (let i = 0; i < 20; i += 1) {
      failures.push(await signIn({}, { login: 'petr', password: `guess-${i}` }, '192.168.1.90'));
    }

    const blocked = await signIn({}, { login: 'petr', password: TEST_PASSWORD }, '192.168.1.90');
    const elsewhere = await signIn({}, { login: 'petr', password: TEST_PASSWORD }, '192.168.1.91');

    expect(failures.map((response) => response.statusCode)).toEqual(Array(20).fill(401));
    expect(blocked.statusCode).toBe(429);
    expect(errorCode(blocked)).toBe('RATE_LIMITED');
    expect(elsewhere.statusCode).toBe(200);
  });

  it('never lets those failures lock out the paired devices at that address, as behind a proxy', async () => {
    const device = addDevice(db, workshopId);
    for (let i = 0; i < 20; i += 1) {
      await signIn({}, { login: 'petr', password: `guess-${i}` }, '192.168.1.92');
    }

    const paired = await signIn(
      credentialHeaders(device),
      { login: 'petr', password: TEST_PASSWORD },
      '192.168.1.92',
    );

    expect(paired.statusCode).toBe(200);
  });

  it("takes the app's session header alone for the app's, which must be paired", async () => {
    const before = devicesCount();

    const response = await signIn(
      { 'x-motoservice-session': 'a token' },
      { login: 'petr', password: TEST_PASSWORD },
    );

    expect([response.statusCode, errorCode(response)]).toEqual([401, 'DEVICE_NOT_PAIRED']);
    expect(devicesCount()).toBe(before);
  });

  it('answers a wrong password and an unknown login alike', async () => {
    const device = addDevice(db, workshopId);

    const wrong = await signIn(credentialHeaders(device), { login: 'petr', password: 'wrong' });
    const unknown = await signIn(credentialHeaders(device), { login: 'nobody', password: 'wrong' });

    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toEqual(unknown.json());
    expect(errorCode(wrong)).toBe('INVALID_CREDENTIALS');
  });

  it('stops a device after five failures, even with the right password, for a quarter of an hour', async () => {
    const device = addDevice(db, workshopId);
    for (let i = 0; i < 5; i += 1) {
      await signIn(
        credentialHeaders(device),
        { login: 'petr', password: `guess-${i}` },
        '192.168.1.60',
      );
    }

    const blocked = await signIn(
      credentialHeaders(device),
      { login: 'petr', password: TEST_PASSWORD },
      '192.168.1.60',
    );
    const elsewhere = await signIn(
      credentialHeaders(addDevice(db, workshopId)),
      {
        login: 'petr',
        password: TEST_PASSWORD,
      },
      '192.168.1.61',
    );
    api.clock.now += 15 * 60 * 1000;
    const later = await signIn(
      credentialHeaders(device),
      { login: 'petr', password: TEST_PASSWORD },
      '192.168.1.60',
    );

    expect(blocked.statusCode).toBe(429);
    expect(errorCode(blocked)).toBe('RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(14 * 60);
    expect(Number(blocked.headers['retry-after'])).toBeLessThanOrEqual(15 * 60);
    expect(elsewhere.statusCode).toBe(200);
    expect(later.statusCode).toBe(200);
  });

  it('counts attempts made all at once, before their passwords are checked', async () => {
    const device = addDevice(db, workshopId);

    const answers = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        signIn(
          credentialHeaders(device),
          { login: 'petr', password: `burst-${i}` },
          '192.168.1.80',
        ),
      ),
    );

    const statuses = answers.map((response) => response.statusCode).sort();
    expect(statuses).toEqual([...Array<number>(5).fill(401), ...Array<number>(7).fill(429)]);
  });

  it('ends the session a browser signs in over, and keeps it when the sign-in is refused', async () => {
    await addUser(db, workshopId, { login: 'Vera', presets: ['mechanic'] });
    const device = addDevice(db, workshopId);
    const first = await signIn(cookieHeader(device), { login: 'petr', password: TEST_PASSWORD });
    const withFirst = {
      cookie: `motoservice_device=${device.credential}; motoservice_session=${sessionCookie(first)}`,
    };

    const refused = await signIn(withFirst, { login: 'vera', password: 'wrong' });
    const stillThere = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: withFirst,
    });
    const second = await signIn(withFirst, { login: 'vera', password: TEST_PASSWORD });
    const gone = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: withFirst,
    });

    expect(refused.statusCode).toBe(401);
    expect(stillThere.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(gone.statusCode).toBe(401);
    expect(errorCode(gone)).toBe('UNAUTHENTICATED');
  });

  it('counts an IPv6 client by its /64 (#60)', async () => {
    // Each from another device and another address of one /64, as privacy extensions hand them out.
    for (let i = 0; i < 20; i += 1) {
      await signIn(
        credentialHeaders(addDevice(db, workshopId)),
        { login: 'petr', password: 'x' },
        `2001:db8:1:2::${(i + 1).toString(16)}`,
      );
    }

    const sameNetwork = await signIn(
      credentialHeaders(addDevice(db, workshopId)),
      { login: 'petr', password: TEST_PASSWORD },
      '2001:db8:1:2:a:b:c:d',
    );
    const otherNetwork = await signIn(
      credentialHeaders(addDevice(db, workshopId)),
      { login: 'petr', password: TEST_PASSWORD },
      '2001:db8:1:3::1',
    );

    expect(sameNetwork.statusCode).toBe(429);
    expect(otherNetwork.statusCode).toBe(200);
  });

  it('stops an address after twenty failures, whatever device it names', async () => {
    for (let i = 0; i < 20; i += 1) {
      await signIn(
        credentialHeaders(addDevice(db, workshopId)),
        { login: 'petr', password: 'x' },
        '192.168.1.70',
      );
    }

    const blocked = await signIn(
      credentialHeaders(addDevice(db, workshopId)),
      { login: 'petr', password: TEST_PASSWORD },
      '192.168.1.70',
    );

    expect(blocked.statusCode).toBe(429);
  });

  it('refuses a request without a login or a password', async () => {
    const device = addDevice(db, workshopId);

    const response = await signIn(credentialHeaders(device), { login: '', password: '' });

    expect(response.statusCode).toBe(400);
  });
});

describe('what the database keeps', () => {
  it('holds no password, device credential or session token in plain text', async () => {
    const password = 'Plain-text-would-show-2026';
    await addUser(db, workshopId, { login: 'careful', password });
    const device = addDevice(db, workshopId, { kind: 'phone' });
    const response = await signIn(credentialHeaders(device), { login: 'careful', password });
    const { token } = signInResult.parse(response.json());
    if (token === undefined) throw new Error('No token');

    const tables = db
      .prepare<[], { name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table'")
      .all();
    const everything = JSON.stringify(
      tables.map(({ name }) => db.prepare(`SELECT * FROM "${name}"`).all()),
    );

    expect(everything).not.toContain(password);
    expect(everything).not.toContain(device.credential);
    expect(everything).not.toContain(token);
  });
});

describe('POST /api/v1/auth/sign-out', () => {
  it('ends the session, so that the next request is turned away', async () => {
    const headers = await signedInAs(api, { login: 'leaving', presets: ['mechanic'] });

    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/sign-out', headers });
    const after = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers });

    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    expect(after.statusCode).toBe(401);
    expect(errorCode(after)).toBe('UNAUTHENTICATED');
    const actions = ormOf(db)
      .select({ action: schema.auditLog.action })
      .from(schema.auditLog)
      .all();
    expect(actions.map((row) => row.action)).toContain('auth.signed_out');
  });

  it('takes an empty body labelled JSON, as some HTTP clients send', async () => {
    const headers = await signedInAs(api, { login: 'terse', presets: ['seller'] });

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/sign-out',
      headers: { ...headers, 'content-type': 'application/json; charset=utf-8' },
      payload: '',
    });

    expect(response.statusCode).toBe(204);
  });

  it('still refuses a body that is no JSON, or poisons prototypes', async () => {
    const headers = await signedInAs(api, { login: 'garbled', presets: ['seller'] });
    const post = (payload: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/auth/sign-out',
        headers: { ...headers, 'content-type': 'application/json' },
        payload,
      });

    expect((await post('{not json')).statusCode).toBe(400);
    expect((await post('{"__proto__": {"x": 1}}')).statusCode).toBe(400);
  });

  it("drops a browser's session cookie", async () => {
    const device = addDevice(db, workshopId);
    const signedIn = await signIn(cookieHeader(device), { login: 'petr', password: TEST_PASSWORD });
    const token =
      /^motoservice_session=([\w-]+)/.exec(String(signedIn.headers['set-cookie']))?.[1] ?? '';

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/sign-out',
      headers: { cookie: `motoservice_device=${device.credential}; motoservice_session=${token}` },
    });

    expect(response.statusCode).toBe(204);
    expect(response.headers['set-cookie']).toEqual([
      'motoservice_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict',
    ]);
  });
});

describe('GET /api/v1/auth/session', () => {
  it('names the user and lists what they may do', async () => {
    const headers = await signedInAs(api, { login: 'Anna', presets: ['owner'] });

    const response = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers });

    expect(session.parse(response.json())).toMatchObject({
      user: { login: 'anna', displayName: 'Anna' },
      permissions: [...PERMISSIONS].sort(),
    });
  });
});
