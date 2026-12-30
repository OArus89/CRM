import { errorResponse, session, setupResult, setupState } from '@motoservice/contracts';
import { ormOf, schema } from '@motoservice/db';
import { PERMISSIONS, PRESETS } from '@motoservice/domain';
import { asc, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalCode, RECOVERY_CODE_GROUPS } from '../../platform/auth/codes.ts';
import { verifyPassword } from '../../platform/auth/secrets.ts';
import {
  buildFreshTestApi,
  buildTestApi,
  TEST_NOW,
  TEST_SETUP_CODE,
  type FreshTestApi,
} from '../../testing.ts';

const PASSWORD = 'Owner-password-2026';
const WRONG_CODE = '0000-0000-0000';
const QUARTER_HOUR_MS = 15 * 60 * 1000;

/** What the setup screen sends, with CODE. */
function setupBody(code = TEST_SETUP_CODE) {
  return {
    code,
    workshop: { name: ' Moto Garage ', timezone: 'europe/moscow' },
    owner: { displayName: ' Ivan Petrov ', login: ' Ivan.Petrov ', password: PASSWORD },
    device: { name: ' Front desk ' },
  };
}

type SetupBody = ReturnType<typeof setupBody>;

const apis: FreshTestApi[] = [];

async function freshApi(options?: Parameters<typeof buildFreshTestApi>[0]) {
  const api = await buildFreshTestApi(options);
  apis.push(api);
  return api;
}

afterEach(async () => {
  await Promise.all(apis.splice(0).map((api) => api.app.close()));
});

function setUp(api: FreshTestApi, body: SetupBody, remoteAddress = '192.168.1.50') {
  return api.app.inject({ method: 'POST', url: '/api/v1/setup', payload: body, remoteAddress });
}

async function setupNeeded(api: { app: FreshTestApi['app'] }) {
  const response = await api.app.inject({ method: 'GET', url: '/api/v1/setup' });
  return setupState.parse(response.json()).needed;
}

const errorCode = (response: { json: () => unknown }) =>
  errorResponse.parse(response.json()).error.code;

/** The cookies a response sets, as the Cookie header the browser sends back. */
function cookiesSet(response: { headers: Record<string, unknown> }): string {
  const headers = response.headers['set-cookie'];
  return (Array.isArray(headers) ? headers.map(String) : [])
    .map((header) => header.split(';')[0])
    .join('; ');
}

/** Every value the database holds, as one text. */
function everything(api: FreshTestApi): string {
  const tables = api.db
    .prepare<[], { name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table'")
    .all();
  return JSON.stringify(tables.map(({ name }) => api.db.prepare(`SELECT * FROM "${name}"`).all()));
}

describe('GET /api/v1/setup', () => {
  it('says a new server waits to be set up, and one that is set up does not', async () => {
    const api = await freshApi();

    const before = await setupNeeded(api);
    await setUp(api, setupBody());

    expect(before).toBe(true);
    expect(await setupNeeded(api)).toBe(false);
  });
});

describe('POST /api/v1/setup', () => {
  it('sets up the workshop, and signs the owner in on the PC that sent it', async () => {
    const api = await freshApi();

    // As a person may type the code: in lowercase, without its hyphens.
    const response = await setUp(api, setupBody('7kq4m2xd9h3b'));

    expect(response.statusCode).toBe(200);
    const { user, recoveryCode, ...rest } = setupResult.parse(response.json());
    expect(user).toMatchObject({ login: 'ivan.petrov', displayName: 'Ivan Petrov' });
    expect(rest).toEqual({
      permissions: [...PERMISSIONS].sort(),
      expiresAt: TEST_NOW + 30 * 24 * 60 * 60 * 1000,
    });
    expect(recoveryCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){4}$/);
    // The PC is paired for as long as a browser keeps a cookie, and the owner signed in on it.
    expect(response.headers['set-cookie']).toEqual([
      expect.stringMatching(
        /^motoservice_device=[\w-]{43}; Path=\/; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict$/,
      ),
      expect.stringMatching(
        /^motoservice_session=[\w-]{43}; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict$/,
      ),
    ]);
    const check = await api.app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: { cookie: cookiesSet(response) },
    });
    expect(check.statusCode).toBe(200);
    expect(session.parse(check.json()).user.login).toBe('ivan.petrov');
  });

  it('keeps the workshop, its presets, the owner, the PC and what happened', async () => {
    const api = await freshApi();

    await setUp(api, setupBody());

    const orm = ormOf(api.db);
    expect(orm.select().from(schema.workshops).all()).toEqual([
      expect.objectContaining({
        name: 'Moto Garage',
        timezone: 'Europe/Moscow',
        currency: 'RUB',
        createdAt: TEST_NOW,
      }),
    ]);
    const presets = orm.select({ preset: schema.permissionSets.preset });
    expect(
      presets
        .from(schema.permissionSets)
        .all()
        .map(({ preset }) => preset)
        .sort(),
    ).toEqual([...PRESETS].sort());
    const [owner, ...others] = orm.select().from(schema.users).all();
    expect(others).toEqual([]);
    expect(owner).toMatchObject({
      login: 'ivan.petrov',
      displayName: 'Ivan Petrov',
      status: 'active',
    });
    expect(
      presets
        .from(schema.userPermissionSets)
        .innerJoin(
          schema.permissionSets,
          eq(schema.permissionSets.id, schema.userPermissionSets.permissionSetId),
        )
        .all(),
    ).toEqual([{ preset: 'owner' }]);
    const [device] = orm.select().from(schema.devices).all();
    expect(device).toMatchObject({ kind: 'pc', name: 'Front desk', revokedAt: null });
    expect(
      orm
        .select()
        .from(schema.auditLog)
        .orderBy(asc(schema.auditLog.id))
        .all()
        .map(({ action, entityType, actorId, deviceId }) => [
          action,
          entityType,
          actorId,
          deviceId,
        ]),
    ).toEqual([
      ['workshop.created', 'workshop', owner?.id, device?.id],
      ['user.created', 'user', owner?.id, device?.id],
      ['device.paired', 'device', owner?.id, device?.id],
      ['auth.signed_in', 'session', owner?.id, device?.id],
    ]);
  });

  it('spends the code, so that it sets the server up once', async () => {
    const api = await freshApi();

    const first = await setUp(api, setupBody());
    const again = await setUp(api, setupBody());

    expect(first.statusCode).toBe(200);
    expect(api.spent()).toBe(1);
    expect(again.statusCode).toBe(409);
    expect(errorCode(again)).toBe('ALREADY_SET_UP');
    expect(ormOf(api.db).select().from(schema.workshops).all()).toHaveLength(1);
  });

  it('lets one of two setups sent at once through', async () => {
    const api = await freshApi();

    const responses = await Promise.all([setUp(api, setupBody()), setUp(api, setupBody())]);

    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    expect(ormOf(api.db).select().from(schema.workshops).all()).toHaveLength(1);
    expect(ormOf(api.db).select().from(schema.users).all()).toHaveLength(1);
  });

  it('answers every wrong code alike, and sets nothing up', async () => {
    const api = await freshApi();

    const answers = await Promise.all(
      ['7KQ4-M2XD-9H3C', WRONG_CODE, 'not a code', '7KQ4-M2XD'].map(async (code) => {
        const response = await setUp(api, setupBody(code));
        return [response.statusCode, errorCode(response)];
      }),
    );

    expect(answers).toEqual(Array(4).fill([401, 'INVALID_SETUP_CODE']));
    expect(api.spent()).toBe(0);
    expect(await setupNeeded(api)).toBe(true);
  });

  it('stops an address after ten wrong codes, even with the right one, for a quarter of an hour', async () => {
    const api = await freshApi();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await setUp(api, setupBody(WRONG_CODE))).statusCode).toBe(401);
    }

    const blocked = await setUp(api, setupBody());
    const elsewhere = await setUp(api, setupBody(WRONG_CODE), '192.168.1.51');
    api.clock.now += QUARTER_HOUR_MS;
    const later = await setUp(api, setupBody());

    expect(blocked.statusCode).toBe(429);
    expect(errorCode(blocked)).toBe('RATE_LIMITED');
    expect(blocked.headers['retry-after']).toBe('900');
    expect(elsewhere.statusCode).toBe(401);
    expect(later.statusCode).toBe(200);
  });

  it('checks the rest before the code, so that a refusal never tells whether the code was right', async () => {
    const api = await freshApi();
    const mistakes: ((body: SetupBody) => void)[] = [
      (body) => (body.workshop.timezone = 'Mars/Olympus'),
      (body) => (body.workshop.timezone = '+03:00'),
      (body) => (body.workshop.name = '   '),
      (body) => (body.owner.login = 'ivan petrov'),
      (body) => (body.owner.password = 'short12'),
      (body) => (body.device.name = ''),
    ];

    const answers = [];
    for (const code of [TEST_SETUP_CODE, WRONG_CODE]) {
      for (const mistake of mistakes) {
        const body = setupBody(code);
        mistake(body);
        const response = await setUp(api, body);
        answers.push([response.statusCode, errorCode(response)]);
      }
    }

    expect(answers).toEqual(Array(12).fill([400, 'VALIDATION_FAILED']));
    expect(api.spent()).toBe(0);
    // Six of them had a wrong code, and none counted as a guess.
    expect((await setUp(api, setupBody())).statusCode).toBe(200);
  });

  it('is refused once the server is set up', async () => {
    const api = await buildTestApi();

    const response = await api.app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: setupBody(),
    });

    expect(response.statusCode).toBe(409);
    expect(errorCode(response)).toBe('ALREADY_SET_UP');
    expect(await setupNeeded(api)).toBe(false);
    await api.app.close();
  });

  it('sets up nothing on a server that has no setup code', async () => {
    const api = await freshApi({ setupCode: null });

    const response = await setUp(api, setupBody());

    expect(response.statusCode).toBe(401);
    expect(errorCode(response)).toBe('INVALID_SETUP_CODE');
  });

  it("answers the owner even when the code's file can't be removed", async () => {
    const api = await freshApi({ spend: () => Promise.reject(new Error('EACCES')) });

    const response = await setUp(api, setupBody());

    expect(response.statusCode).toBe(200);
    expect(api.spent()).toBe(1);
  });
});

describe('what setting up keeps', () => {
  it('holds no password, code or credential in plain text', async () => {
    const api = await freshApi();

    const response = await setUp(api, setupBody());

    const { recoveryCode } = setupResult.parse(response.json());
    const credentials = cookiesSet(response)
      .split('; ')
      .map((cookie) => cookie.slice(cookie.indexOf('=') + 1));
    expect(credentials).toHaveLength(2);
    const kept = everything(api);
    for (const secret of [
      PASSWORD,
      TEST_SETUP_CODE,
      TEST_SETUP_CODE.replaceAll('-', ''),
      recoveryCode,
      recoveryCode.replaceAll('-', ''),
      ...credentials,
    ]) {
      expect(kept).not.toContain(secret);
    }
  });

  it("keeps a hash of the recovery code that knows it however it's typed", async () => {
    const api = await freshApi();

    const response = await setUp(api, setupBody());

    const { recoveryCode } = setupResult.parse(response.json());
    const [owner] = ormOf(api.db).select().from(schema.users).all();
    const hash = owner?.recoveryCodeHash ?? '';
    const typed = canonicalCode(recoveryCode.toLowerCase(), RECOVERY_CODE_GROUPS) ?? '';
    expect(await verifyPassword(typed, hash)).toBe(true);
    expect(await verifyPassword('0'.repeat(20), hash)).toBe(false);
  });
});
