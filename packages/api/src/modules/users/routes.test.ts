import { errorResponse, session } from '@motoservice/contracts';
import { ormOf, schema } from '@motoservice/db';
import {
  LOGIN_MAX_LENGTH,
  NAME_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PRESETS,
  USER_PERMISSION_SETS_MAX,
} from '@motoservice/domain';
import { and, eq, isNotNull } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_AUTH_SETTINGS } from '../../platform/auth/caller.ts';
import { hashToken, verifyPassword } from '../../platform/auth/secrets.ts';
import {
  addDevice,
  addPermissionSet,
  addPresetSets,
  addUser,
  buildTestApi,
  openSession,
  signedInAs,
  TEST_NOW,
  TEST_PASSWORD,
} from '../../testing.ts';

const api = await buildTestApi();
const { app, db, workshopId } = api;
afterAll(() => app.close());

/** The owner, whose preset alone holds users.manage. */
const owner = await signedInAs(api, { login: 'owner', presets: ['owner'] });

/** A user to name in the paths of changes. */
const mechanicId = await addUser(db, workshopId, { login: 'mechanic', presets: ['mechanic'] });

/** The presets' sets, as the setup makes them for a workshop. */
const sets = addPresetSets(db, workshopId);

const KEY = { 'idempotency-key': 'test-key' };

/** A temporary password such as the web makes up for the owner: three groups of four. */
const TEMPORARY = '7KQ4-M2XD-9H3B';

function code(response: { json: () => unknown }): string {
  return errorResponse.parse(response.json()).error.code;
}

function send(
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  payload?: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method,
    url,
    headers: { ...owner, ...headers },
    ...(payload !== undefined && { payload }),
  });
}

function create(payload: Record<string, unknown>, headers: Record<string, string> = KEY) {
  return send('POST', '/api/v1/users', payload, headers);
}

/** What the form that adds a user sends. */
function newUser(fields: Record<string, unknown> = {}) {
  return {
    login: 'Ivan.Petrov',
    displayName: 'Ivan Petrov',
    password: TEMPORARY,
    permissionSetIds: [sets.mechanic],
    ...fields,
  };
}

function edit(payload: Record<string, unknown>) {
  return send('PATCH', `/api/v1/users/${mechanicId}`, payload);
}

function changeOwn(payload: Record<string, unknown>, headers: Record<string, string> = KEY) {
  return send('POST', '/api/v1/auth/change-password', payload, headers);
}

// The contracts of #152: the server issue (#153) replaces the stubs and these tests.
describe('the routes of users', () => {
  it('answer NOT_IMPLEMENTED until their use cases land, once a request passes its schema', async () => {
    const user = `/api/v1/users/${mechanicId}`;
    const tenSets = PRESETS.map((preset) => sets[preset]);
    while (tenSets.length < USER_PERMISSION_SETS_MAX)
      tenSets.push(addPermissionSet(db, workshopId));

    for (const response of [
      await send('GET', '/api/v1/users'),
      await send('GET', '/api/v1/users?deactivated=true'),
      await send('GET', '/api/v1/users?deactivated=false'),
      await create(newUser()),
      // Giving the owner preset, confirmed with the caller's own password (decision 4).
      await create(
        newUser({ permissionSetIds: [sets.owner, sets.mechanic], callerPassword: TEST_PASSWORD }),
      ),
      // The longest login and name, the shortest password and the most sets.
      await create(
        newUser({
          login: 'x'.repeat(LOGIN_MAX_LENGTH),
          displayName: 'x'.repeat(NAME_MAX_LENGTH),
          password: 'x'.repeat(PASSWORD_MIN_LENGTH),
          permissionSetIds: tenSets,
        }),
      ),
      await send('GET', user),
      await edit({ version: 1 }),
      await edit({
        version: 1,
        displayName: ' Ivan Petrov ',
        login: 'IVAN',
        permissionSetIds: [sets.owner],
        callerPassword: TEST_PASSWORD,
      }),
      await send('POST', `${user}/reset-password`, {
        version: 1,
        password: 'x'.repeat(PASSWORD_MAX_LENGTH),
      }),
      await send('POST', `${user}/deactivate`, { version: 1 }),
      await send('POST', `${user}/reactivate`, { version: 1, callerPassword: TEST_PASSWORD }),
      await send('POST', `${user}/sessions/x/end`),
      await send('GET', '/api/v1/permission-sets'),
      await changeOwn({ currentPassword: TEST_PASSWORD, newPassword: 'New password 2027' }),
    ]) {
      expect(response.statusCode).toBe(501);
      expect(code(response)).toBe('NOT_IMPLEMENTED');
    }
  });

  it("refuse a create, or a change of one's own password, without an Idempotency-Key", async () => {
    for (const response of [
      await create(newUser(), {}),
      await changeOwn({ currentPassword: TEST_PASSWORD, newPassword: 'New password 2027' }, {}),
    ]) {
      expect(response.statusCode).toBe(400);
      expect(code(response)).toBe('VALIDATION_FAILED');
    }
  });

  it('refuse a new password shorter than 8 characters, or longer than 1024', async () => {
    const short = 'x'.repeat(PASSWORD_MIN_LENGTH - 1);
    const long = 'x'.repeat(PASSWORD_MAX_LENGTH + 1);
    const reset = (password: string) =>
      send('POST', `/api/v1/users/${mechanicId}/reset-password`, { version: 1, password });

    for (const response of [
      await create(newUser({ password: short })),
      await create(newUser({ password: long })),
      await reset(short),
      await reset(long),
      await changeOwn({ currentPassword: TEST_PASSWORD, newPassword: short }),
      await changeOwn({ currentPassword: TEST_PASSWORD, newPassword: long }),
    ]) {
      expect(response.statusCode).toBe(400);
      expect(code(response)).toBe('VALIDATION_FAILED');
    }
  });

  it('need a login, a name and one to ten permission sets, which an edit never clears', async () => {
    const elevenSets = Array.from(
      { length: USER_PERMISSION_SETS_MAX + 1 },
      (_, index) => `${index}`,
    );
    const without = (field: string) =>
      Object.fromEntries(Object.entries(newUser()).filter(([key]) => key !== field));

    for (const response of [
      await create(without('login')),
      await create(without('displayName')),
      await create(without('password')),
      await create(without('permissionSetIds')),
      await create(newUser({ login: '   ' })),
      await create(newUser({ login: 'x'.repeat(LOGIN_MAX_LENGTH + 1) })),
      await create(newUser({ displayName: '   ' })),
      await create(newUser({ displayName: 'x'.repeat(NAME_MAX_LENGTH + 1) })),
      await create(newUser({ permissionSetIds: [] })),
      await create(newUser({ permissionSetIds: elevenSets })),
      await create(newUser({ permissionSetIds: [''] })),
      await edit({ version: 1, login: null }),
      await edit({ version: 1, login: '' }),
      await edit({ version: 1, displayName: null }),
      await edit({ version: 1, displayName: ' ' }),
      await edit({ version: 1, permissionSetIds: null }),
      await edit({ version: 1, permissionSetIds: [] }),
    ]) {
      expect(response.statusCode, response.body).toBe(400);
      expect(code(response)).toBe('VALIDATION_FAILED');
    }
  });

  it('need the version of the user for every change to them', async () => {
    const user = `/api/v1/users/${mechanicId}`;

    for (const response of [
      await edit({ displayName: 'Ivan Petrov' }),
      await edit({ version: '1' }),
      await send('POST', `${user}/reset-password`, { password: TEMPORARY }),
      await send('POST', `${user}/deactivate`, {}),
      await send('POST', `${user}/reactivate`, { callerPassword: TEST_PASSWORD }),
    ]) {
      expect(response.statusCode).toBe(400);
      expect(code(response)).toBe('VALIDATION_FAILED');
    }
  });

  it('take an empty password to confirm as none, as a form with the field hidden sends it', async () => {
    for (const response of [
      await send('POST', `/api/v1/users/${mechanicId}/deactivate`, {
        version: 1,
        callerPassword: '',
      }),
      await create(newUser({ callerPassword: '' })),
    ]) {
      expect(response.statusCode).toBe(501);
    }
  });

  it('refuse an empty current password', async () => {
    const response = await changeOwn({ currentPassword: '', newPassword: 'New password 2027' });
    expect(response.statusCode).toBe(400);
    expect(code(response)).toBe('VALIDATION_FAILED');
  });

  it('list the active users or the deactivated ones, and nothing else', async () => {
    const response = await send('GET', '/api/v1/users?deactivated=yes');

    expect(response.statusCode).toBe(400);
    expect(code(response)).toBe('VALIDATION_FAILED');
  });

  it('let a user with a temporary password change it, and do nothing else', async () => {
    // An owner, who holds every permission, so that only the password holds them back.
    const temporary = await signedInAs(api, {
      login: 'temporary',
      presets: ['owner'],
      mustChangePassword: true,
    });
    const ask = (method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) =>
      app.inject({
        method,
        url,
        headers: { ...temporary, ...KEY },
        ...(payload !== undefined && { payload }),
      });

    const current = await ask('GET', '/api/v1/auth/session');
    const changed = await ask('POST', '/api/v1/auth/change-password', {
      currentPassword: TEST_PASSWORD,
      newPassword: 'New password 2027',
    });
    const listed = await ask('GET', '/api/v1/users');

    expect(session.parse(current.json())).toMatchObject({ passwordChangeRequired: true });
    expect([changed.statusCode, code(changed)]).toEqual([501, 'NOT_IMPLEMENTED']);
    expect([listed.statusCode, code(listed)]).toEqual([403, 'PASSWORD_CHANGE_REQUIRED']);
    // The message, for developers, names the way out.
    expect(errorResponse.parse(listed.json()).error.message).toContain(
      'POST /auth/change-password',
    );
  });
});

describe('the test factories', () => {
  it('add a user as the server stores them, with the password, status and sets given', async () => {
    const senior = addPermissionSet(db, workshopId, {
      name: ' Senior\u200b mechanic ',
      // Any code, such as one of a newer release.
      permissions: ['readings.lower', 'work_orders.read_all'],
    });

    const id = await addUser(db, workshopId, {
      login: ' Anna.Smirnova ',
      displayName: ' Anna\tSmirnova\u200b ',
      password: TEMPORARY,
      presets: ['receptionist'],
      permissionSetIds: [senior],
      status: 'deactivated',
      mustChangePassword: true,
      createdAt: TEST_NOW - 60_000,
    });

    const orm = ormOf(db);
    const row = orm.select().from(schema.users).where(eq(schema.users.id, id)).get();
    expect(row).toMatchObject({
      workshopId,
      login: 'anna.smirnova',
      // On one line, without what shows as nothing, as the server keeps a name.
      displayName: 'Anna Smirnova',
      status: 'deactivated',
      mustChangePassword: true,
      version: 1,
      createdAt: TEST_NOW - 60_000,
      updatedAt: TEST_NOW - 60_000,
    });
    expect(await verifyPassword(TEMPORARY, row?.passwordHash ?? '')).toBe(true);
    const held = orm
      .select({ id: schema.userPermissionSets.permissionSetId })
      .from(schema.userPermissionSets)
      .where(eq(schema.userPermissionSets.userId, id))
      .all()
      .map((each) => each.id);
    expect(held.sort()).toEqual([sets.receptionist, senior].sort());
    expect(
      orm.select().from(schema.permissionSets).where(eq(schema.permissionSets.id, senior)).get(),
    ).toMatchObject({ workshopId, preset: null, name: 'Senior mechanic', version: 1 });
    const codes = orm
      .select({ permission: schema.permissionSetPermissions.permission })
      .from(schema.permissionSetPermissions)
      .where(eq(schema.permissionSetPermissions.permissionSetId, senior))
      .all()
      .map((each) => each.permission);
    expect(codes.sort()).toEqual(['readings.lower', 'work_orders.read_all']);
  });

  it("add each preset's set once, as the setup does, which users with the preset hold", () => {
    const mechanicSets = ormOf(db)
      .select({ id: schema.userPermissionSets.permissionSetId })
      .from(schema.userPermissionSets)
      .where(eq(schema.userPermissionSets.userId, mechanicId))
      .all();

    const again = addPresetSets(db, workshopId);

    expect(again).toEqual(sets);
    expect(Object.keys(again)).toEqual([...PRESETS]);
    const presets = ormOf(db)
      .select({ preset: schema.permissionSets.preset })
      .from(schema.permissionSets)
      .where(
        and(
          eq(schema.permissionSets.workshopId, workshopId),
          isNotNull(schema.permissionSets.preset),
        ),
      )
      .all();
    expect(presets.map((each) => each.preset).sort()).toEqual([...PRESETS].sort());
    // The mechanic was added before the presets' rows: addUser made theirs, which stayed.
    expect(mechanicSets).toEqual([{ id: sets.mechanic }]);
  });

  it('add sets the workshop made with names of their own unless given', () => {
    const first = addPermissionSet(db, workshopId);
    const second = addPermissionSet(db, workshopId);
    const orm = ormOf(db);

    const names = [first, second].map(
      (id) =>
        orm.select().from(schema.permissionSets).where(eq(schema.permissionSets.id, id)).get()
          ?.name,
    );
    const codes = orm
      .select({ permission: schema.permissionSetPermissions.permission })
      .from(schema.permissionSetPermissions)
      .where(eq(schema.permissionSetPermissions.permissionSetId, first))
      .all();

    expect(new Set(names).size).toBe(2);
    expect(codes).toEqual([{ permission: 'scan.resolve' }]);
  });

  it('open a session on a named device, last used and ended when given', () => {
    const device = addDevice(db, workshopId, { kind: 'phone', name: 'Pixel 8' });
    const signedInAt = TEST_NOW - 3_600_000;

    const token = openSession(db, {
      workshopId,
      userId: mechanicId,
      deviceId: device.id,
      at: signedInAt,
      lastSeenAt: TEST_NOW - 60_000,
      endedAt: TEST_NOW,
    });

    const orm = ormOf(db);
    expect(
      orm.select().from(schema.devices).where(eq(schema.devices.id, device.id)).get(),
    ).toMatchObject({ kind: 'phone', name: 'Pixel 8' });
    expect(
      orm
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.tokenHash, hashToken(token)))
        .get(),
    ).toMatchObject({
      userId: mechanicId,
      deviceId: device.id,
      createdAt: signedInAt,
      lastSeenAt: TEST_NOW - 60_000,
      expiresAt: signedInAt + DEFAULT_AUTH_SETTINGS.sessionMaxMs,
      endedAt: TEST_NOW,
    });
  });
});
