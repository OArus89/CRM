import {
  errorResponse,
  permissionSetList,
  session as sessionSchema,
  user as userSchema,
  userList,
  type User,
} from '@motoservice/contracts';
import { ormOf, schema, type Sqlite } from '@motoservice/db';
import {
  LOGIN_MAX_LENGTH,
  NAME_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PRESETS,
  presetPermissions,
  USER_PERMISSION_SETS_MAX,
  type Preset,
} from '@motoservice/domain';
import { and, eq, isNotNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_AUTH_SETTINGS } from '../../platform/auth/caller.ts';
import { hashToken, verifyPassword } from '../../platform/auth/secrets.ts';
import {
  addClient,
  addDevice,
  addPermissionSet,
  addReading,
  addVehicle,
  addPresetSets,
  addUser,
  addWorkshop,
  buildFreshTestApi,
  buildTestApi,
  credentialHeaders,
  openSession,
  signedInAsDefaultOwner,
  TEST_NOW,
  TEST_PASSWORD,
  type TestApi,
  type TestDevice,
  type TestUser,
} from '../../testing.ts';
import { activeUsersHolding } from './users.ts';

/** A temporary password such as the web makes up for the owner: three groups of four. */
const TEMPORARY = '7KQ4-M2XD-9H3B';
const OTHER_TEMPORARY = 'P9V2-L7QW-4ZR8';

let api: TestApi;
let db: Sqlite;
let workshopId: string;
/** The presets' sets, as the setup makes them for a workshop. */
let sets: Readonly<Record<Preset, string>>;
/** The owner, whose preset alone holds users.manage. */
let owner: Person;

/** A user signed in on a device of their own. */
interface Person {
  readonly id: string;
  readonly headers: Record<string, string>;
  readonly device: TestDevice;
}

beforeEach(async () => {
  api = await buildTestApi();
  ({ db, workshopId } = api);
  sets = addPresetSets(db, workshopId);
  owner = await person({ login: 'owner', displayName: 'Olga Owner', presets: ['owner'] });
});

afterEach(async () => {
  await api.app.close();
});

/** A user as addUser adds them, signed in on a new device. */
async function person(user: TestUser): Promise<Person> {
  const id = await addUser(db, workshopId, user);
  return { id, ...signedIn(id) };
}

/** The user USER_ID signed in on DEVICE, another user's, as on a shared PC. */
function sharing(device: TestDevice, userId: string) {
  const token = openSession(db, { workshopId, userId, deviceId: device.id, at: api.clock.now });
  return { headers: credentialHeaders(device, token) };
}

/** A new session of the user USER_ID, on a new device of KIND and NAME, begun now. */
function signedIn(userId: string, kind: 'pc' | 'phone' = 'pc', name?: string) {
  const device = addDevice(db, workshopId, { kind, ...(name !== undefined && { name }) });
  const token = openSession(db, { workshopId, userId, deviceId: device.id, at: api.clock.now });
  return { device, headers: credentialHeaders(device, token) };
}

function send(
  who: { readonly headers: Record<string, string> },
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  payload?: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  return api.app.inject({
    method,
    url,
    headers: { ...who.headers, ...headers },
    ...(payload !== undefined && { payload }),
  });
}

let keys = 0;
/** A new Idempotency-Key. */
function newKey(): Record<string, string> {
  keys += 1;
  return { 'idempotency-key': `key-${keys}` };
}

function create(
  payload: Record<string, unknown>,
  key = newKey(),
  who: { readonly headers: Record<string, string> } = owner,
) {
  return send(who, 'POST', '/api/v1/users', payload, key);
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

const userUrl = (id: string) => `/api/v1/users/${id}`;

function edit(
  id: string,
  payload: Record<string, unknown>,
  who: { readonly headers: Record<string, string> } = owner,
) {
  return send(who, 'PATCH', userUrl(id), payload);
}

function act(
  id: string,
  action: 'reset-password' | 'deactivate' | 'reactivate',
  payload: Record<string, unknown>,
  who: { readonly headers: Record<string, string> } = owner,
) {
  return send(who, 'POST', `${userUrl(id)}/${action}`, payload);
}

function code(response: { json: () => unknown }): string {
  return errorResponse.parse(response.json()).error.code;
}

function status(response: { statusCode: number; json: () => unknown }): [number, string] {
  return [response.statusCode, response.statusCode < 400 ? 'ok' : code(response)];
}

function card(response: { statusCode: number; json: () => unknown; body: string }): User {
  expect(response.statusCode, response.body).toBeLessThan(300);
  return userSchema.parse(response.json());
}

function row(id: string) {
  const found = ormOf(db).select().from(schema.users).where(eq(schema.users.id, id)).get();
  if (found === undefined) throw new Error(`No user ${id}`);
  return found;
}

/** The audit entries about the entity ENTITY_ID, but for the sign-ins and their refusals. */
function auditOf(entityId: string) {
  return db
    .prepare<
      [string],
      { action: string; actor_id: string | null; device_id: string | null; changes: string | null }
    >(
      "SELECT action, actor_id, device_id, changes FROM audit_log WHERE entity_id = ? AND action NOT LIKE 'auth.sign_in%' ORDER BY at, id",
    )
    .all(entityId)
    .map((entry) => ({
      action: entry.action,
      actorId: entry.actor_id,
      deviceId: entry.device_id,
      changes: entry.changes === null ? null : (JSON.parse(entry.changes) as unknown),
    }));
}

function userCount(): number {
  return (db.prepare('SELECT count(*) AS count FROM users').get() as { count: number }).count;
}

/** Signs in on a paired device, as the app does: the answer, and the headers that follow it. */
async function signIn(login: string, password: string) {
  const device = addDevice(db, workshopId, { kind: 'phone' });
  const response = await api.app.inject({
    method: 'POST',
    url: '/api/v1/auth/sign-in',
    headers: credentialHeaders(device),
    payload: { login, password },
  });
  const token = response.json<{ token?: string }>().token;
  return { response, headers: credentialHeaders(device, token) };
}

describe('the schemas of users', () => {
  it('take the longest login and name, the shortest password and the most sets', async () => {
    const tenSets = PRESETS.filter((preset) => preset !== 'owner').map((preset) => sets[preset]);
    while (tenSets.length < USER_PERMISSION_SETS_MAX)
      tenSets.push(addPermissionSet(db, workshopId));

    const created = await create(
      newUser({
        login: 'x'.repeat(LOGIN_MAX_LENGTH),
        displayName: 'x'.repeat(NAME_MAX_LENGTH),
        password: 'x'.repeat(PASSWORD_MIN_LENGTH),
        permissionSetIds: tenSets,
      }),
    );

    expect(card(created).permissionSets).toHaveLength(USER_PERMISSION_SETS_MAX);
  });

  it("refuse a create, or a change of one's own password, without an Idempotency-Key", async () => {
    for (const response of [
      await create(newUser(), {}),
      await send(owner, 'POST', '/api/v1/auth/change-password', {
        currentPassword: TEST_PASSWORD,
        newPassword: 'New password 2027',
      }),
    ]) {
      expect(status(response)).toEqual([400, 'VALIDATION_FAILED']);
    }
  });

  it('refuse a new password shorter than 8 characters, or longer than 1024', async () => {
    const mechanic = await addUser(db, workshopId, { login: 'mechanic', presets: ['mechanic'] });
    const short = 'x'.repeat(PASSWORD_MIN_LENGTH - 1);
    const long = 'x'.repeat(PASSWORD_MAX_LENGTH + 1);

    for (const response of [
      await create(newUser({ password: short })),
      await create(newUser({ password: long })),
      await act(mechanic, 'reset-password', { version: 1, password: short }),
      await act(mechanic, 'reset-password', { version: 1, password: long }),
      await send(
        owner,
        'POST',
        '/api/v1/auth/change-password',
        { currentPassword: TEST_PASSWORD, newPassword: short },
        newKey(),
      ),
    ]) {
      expect(status(response)).toEqual([400, 'VALIDATION_FAILED']);
    }
    expect(row(mechanic).version).toBe(1);
  });

  it('need a login, a name and one to ten sets, which an edit never clears', async () => {
    const mechanic = await addUser(db, workshopId, { login: 'mechanic', presets: ['mechanic'] });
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
      await edit(mechanic, { version: 1, login: null }),
      await edit(mechanic, { version: 1, login: '' }),
      await edit(mechanic, { version: 1, displayName: null }),
      await edit(mechanic, { version: 1, permissionSetIds: null }),
      await edit(mechanic, { version: 1, permissionSetIds: [] }),
      await edit(mechanic, { displayName: 'Ivan Petrov' }),
      await edit(mechanic, { version: '1' }),
      await act(mechanic, 'reset-password', { password: TEMPORARY }),
      await act(mechanic, 'deactivate', {}),
      await act(mechanic, 'reactivate', { callerPassword: TEST_PASSWORD }),
      await send(owner, 'GET', '/api/v1/users?deactivated=yes'),
      await send(
        owner,
        'POST',
        '/api/v1/auth/change-password',
        { currentPassword: '', newPassword: 'New password 2027' },
        newKey(),
      ),
    ]) {
      expect(status(response), response.body).toEqual([400, 'VALIDATION_FAILED']);
    }
    expect(userCount()).toBe(2);
    expect(row(mechanic).version).toBe(1);
  });
});

describe('creating a user (AUTH-002)', () => {
  it('adds them active, with the temporary password, and records it by name only', async () => {
    api.clock.now += 1_000;

    const created = card(await create(newUser()));

    expect(created).toEqual({
      id: expect.any(String) as string,
      login: 'ivan.petrov',
      displayName: 'Ivan Petrov',
      status: 'active',
      permissionSets: [{ id: sets.mechanic, preset: 'mechanic', name: null }],
      mustChangePassword: true,
      lastSignInAt: null,
      version: 1,
      lastSeenAt: null,
      sessions: [],
      createdAt: api.clock.now,
      updatedAt: api.clock.now,
    });
    expect(await verifyPassword(TEMPORARY, row(created.id).passwordHash)).toBe(true);
    const listed = userList.parse((await send(owner, 'GET', '/api/v1/users')).json());
    expect(listed.users.map((user) => user.login)).toEqual(['ivan.petrov', 'owner']);
    expect(auditOf(created.id)).toEqual([
      {
        action: 'user.created',
        actorId: owner.id,
        deviceId: owner.device.id,
        changes: {
          login: [null, null],
          displayName: [null, null],
          status: [null, 'active'],
          permissionSets: [null, [sets.mechanic]],
        },
      },
    ]);
  });

  it('keeps the user to a temporary password until they choose their own (AUTH-002)', async () => {
    card(await create(newUser()));

    const { response, headers } = await signIn('IVAN.PETROV', TEMPORARY);
    const them = { headers };
    const blocked = await send(them, 'GET', '/api/v1/services');
    const finish = await send(them, 'POST', '/api/v1/setup/finish', {
      workshop: { name: 'Synthetic Workshop', timezone: 'Europe/Moscow' },
      owner: { displayName: 'Ivan Petrov', login: 'ivan', password: 'New password 2027' },
    });
    const changed = await send(
      them,
      'POST',
      '/api/v1/auth/change-password',
      { currentPassword: TEMPORARY, newPassword: 'New password 2027' },
      newKey(),
    );

    expect(sessionSchema.parse(response.json())).toMatchObject({ passwordChangeRequired: true });
    expect(status(blocked)).toEqual([403, 'PASSWORD_CHANGE_REQUIRED']);
    expect(status(finish)).toEqual([409, 'ALREADY_SET_UP']);
    expect(sessionSchema.parse(changed.json())).toMatchObject({ passwordChangeRequired: false });
    expect((await send(them, 'GET', '/api/v1/services')).statusCode).toBe(200);
    expect((await api.app.inject({ method: 'GET', url: '/api/v1/setup' })).json()).toMatchObject({
      needed: false,
    });
  });

  it('refuses a login another user has, a deactivated one too, until that account is renamed', async () => {
    const first = card(await create(newUser()));
    expect(status(await create(newUser({ login: 'IVAN.PETROV' })))).toEqual([409, 'LOGIN_TAKEN']);
    card(await act(first.id, 'deactivate', { version: 1 }));
    const key = newKey();
    expect(status(await create(newUser({ login: 'ivan.petrov' }), key))).toEqual([
      409,
      'LOGIN_TAKEN',
    ]);
    expect(status(await create(newUser({ login: 'ivan petrov' })))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);

    card(await edit(first.id, { version: 2, login: 'ivan.petrov.old' }));

    // A refusal keeps nothing for its key: the same request goes through once the clash is gone.
    expect(card(await create(newUser({ login: 'ivan.petrov' }), key)).login).toBe('ivan.petrov');
    expect(userCount()).toBe(3);
  });

  it('refuses a blank name, repeated sets and sets that are not the workshop’s, saving nothing', async () => {
    const otherWorkshop = addWorkshop(db, 'Other workshop');
    const foreign = addPermissionSet(db, otherWorkshop);

    expect(status(await create(newUser({ displayName: '\u200b\u200b' })))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect(
      status(await create(newUser({ permissionSetIds: [sets.mechanic, sets.mechanic] }))),
    ).toEqual([400, 'VALIDATION_FAILED']);
    expect(status(await create(newUser({ permissionSetIds: ['no-such-set'] })))).toEqual([
      422,
      'PERMISSION_SET_NOT_FOUND',
    ]);
    expect(status(await create(newUser({ permissionSetIds: [sets.mechanic, foreign] })))).toEqual([
      422,
      'PERMISSION_SET_NOT_FOUND',
    ]);
    expect(userCount()).toBe(1);
  });

  it('gives a retry the user the first request added, even with another password (spec §15 case 5)', async () => {
    const key = newKey();

    const first = card(await create(newUser(), key));
    api.clock.now += 60_000;
    const retry = card(await create(newUser({ password: OTHER_TEMPORARY }), key));
    const reused = await create(newUser({ login: 'someone.else' }), key);

    expect(retry).toEqual(first);
    expect(userCount()).toBe(2);
    expect(await verifyPassword(TEMPORARY, row(first.id).passwordHash)).toBe(true);
    expect(status(reused)).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
    // Only the id: nothing a password could be guessed from.
    expect(db.prepare('SELECT operation, result FROM operations').all()).toEqual([
      { operation: 'create_user', result: JSON.stringify({ id: first.id }) },
    ]);
  });

  it("needs the caller's own password to give the owner preset, and none for a mechanic (decision 4)", async () => {
    const asOwner = newUser({ login: 'second.owner', permissionSetIds: [sets.owner] });

    expect(status(await create(asOwner))).toEqual([403, 'PASSWORD_CONFIRMATION_REQUIRED']);
    expect(status(await create({ ...asOwner, callerPassword: '' }))).toEqual([
      403,
      'PASSWORD_CONFIRMATION_REQUIRED',
    ]);
    expect(status(await create({ ...asOwner, callerPassword: 'not mine' }))).toEqual([
      403,
      'WRONG_PASSWORD',
    ]);
    expect(userCount()).toBe(1);

    expect(
      card(await create({ ...asOwner, callerPassword: TEST_PASSWORD })).permissionSets,
    ).toEqual([{ id: sets.owner, preset: 'owner', name: null }]);
    // A password a change doesn't need is ignored, even a wrong one.
    expect(card(await create(newUser({ callerPassword: 'not mine' }))).login).toBe('ivan.petrov');
  });
});

describe('editing a user', () => {
  let mechanic: Person;

  beforeEach(async () => {
    mechanic = await person({
      login: 'mechanic',
      displayName: 'Mark Mechanic',
      presets: ['mechanic'],
    });
  });

  it('changes the name, the login and the sets sent, and their sessions go on', async () => {
    api.clock.now += 1_000;

    const edited = card(
      await edit(mechanic.id, {
        version: 1,
        displayName: ' Mark\tMechanic Jr ',
        login: 'Mark.M',
        permissionSetIds: [sets.receptionist, sets.mechanic],
      }),
    );

    expect(edited).toMatchObject({
      login: 'mark.m',
      displayName: 'Mark Mechanic Jr',
      permissionSets: [
        { id: sets.receptionist, preset: 'receptionist', name: null },
        { id: sets.mechanic, preset: 'mechanic', name: null },
      ],
      version: 2,
      updatedAt: api.clock.now,
    });
    expect(auditOf(mechanic.id)).toEqual([
      {
        action: 'user.updated',
        actorId: owner.id,
        deviceId: owner.device.id,
        changes: { displayName: [null, null], login: [null, null] },
      },
      {
        action: 'user.permission_sets_changed',
        actorId: owner.id,
        deviceId: owner.device.id,
        changes: {
          permissionSets: [[sets.mechanic], [sets.mechanic, sets.receptionist].sort()],
        },
      },
    ]);
    // New sets apply at once, and no session ends.
    expect((await send(mechanic, 'GET', '/api/v1/clients')).statusCode).toBe(200);
  });

  it('answers an edit that changes nothing with the user as they are', async () => {
    const other = addPermissionSet(db, workshopId);
    card(await edit(mechanic.id, { version: 1, permissionSetIds: [sets.mechanic, other] }));

    const same = card(
      await edit(mechanic.id, {
        version: 2,
        login: 'MECHANIC',
        displayName: 'Mark\u200b Mechanic',
        permissionSetIds: [other, sets.mechanic],
      }),
    );

    expect(same.version).toBe(2);
    expect(auditOf(mechanic.id)).toHaveLength(1);
    // Its version must still match.
    expect(status(await edit(mechanic.id, { version: 1 }))).toEqual([409, 'CONFLICT']);
  });

  it('refuses a stale version: the second of two owners who read the same one (AC 16)', async () => {
    const second = await person({ login: 'second', presets: ['owner'] });

    card(await edit(mechanic.id, { version: 1, displayName: 'First save' }));
    const late = await edit(mechanic.id, { version: 1, displayName: 'Second save' }, second);

    expect(status(late)).toEqual([409, 'CONFLICT']);
    expect(row(mechanic.id).displayName).toBe('First save');
  });

  it('applies new sets at the next request, with no new sign-in (AC 11)', async () => {
    const receptionist = await person({ login: 'reception', presets: ['receptionist'] });
    expect((await send(receptionist, 'GET', '/api/v1/clients')).statusCode).toBe(200);

    card(await edit(receptionist.id, { version: 1, permissionSetIds: [sets.mechanic] }));

    expect(status(await send(receptionist, 'GET', '/api/v1/clients'))).toEqual([403, 'FORBIDDEN']);
    expect((await send(receptionist, 'GET', '/api/v1/services')).statusCode).toBe(200);
    expect(auditOf(receptionist.id)).toEqual([
      expect.objectContaining({
        action: 'user.permission_sets_changed',
        changes: { permissionSets: [[sets.receptionist], [sets.mechanic]] },
      }),
    ]);
  });

  it('refuses a login another user has, and sets that are not the workshop’s', async () => {
    const otherWorkshop = addWorkshop(db, 'Other workshop');
    const foreign = addPermissionSet(db, otherWorkshop);

    expect(status(await edit(mechanic.id, { version: 1, login: 'Owner' }))).toEqual([
      409,
      'LOGIN_TAKEN',
    ]);
    expect(status(await edit(mechanic.id, { version: 1, permissionSetIds: [foreign] }))).toEqual([
      422,
      'PERMISSION_SET_NOT_FOUND',
    ]);
    expect(
      status(await edit(mechanic.id, { version: 1, permissionSetIds: [sets.seller, sets.seller] })),
    ).toEqual([400, 'VALIDATION_FAILED']);
    expect(status(await edit(mechanic.id, { version: 1, displayName: '\u200b' }))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect(row(mechanic.id).version).toBe(1);
  });

  it('keeps an active owner: the last one may not give up the preset (AC 8)', async () => {
    const response = await edit(owner.id, {
      version: 1,
      permissionSetIds: [sets.receptionist],
      callerPassword: TEST_PASSWORD,
    });

    expect(status(response)).toEqual([409, 'LAST_OWNER']);
    expect(row(owner.id).version).toBe(1);
    expect(auditOf(owner.id)).toEqual([]);

    // With another owner, they may.
    await addUser(db, workshopId, { login: 'second', presets: ['owner'] });
    expect(
      card(
        await edit(owner.id, {
          version: 1,
          permissionSetIds: [sets.receptionist],
          callerPassword: TEST_PASSWORD,
        }),
      ).permissionSets,
    ).toEqual([{ id: sets.receptionist, preset: 'receptionist', name: null }]);
  });

  it("needs the caller's own password to give or take the owner preset, or change an owner's login (decision 4)", async () => {
    const second = await person({ login: 'second', presets: ['owner'] });
    const give = { version: 1, permissionSetIds: [sets.owner, sets.mechanic] };

    expect(status(await edit(mechanic.id, give))).toEqual([403, 'PASSWORD_CONFIRMATION_REQUIRED']);
    expect(status(await edit(mechanic.id, { ...give, callerPassword: 'not mine' }))).toEqual([
      403,
      'WRONG_PASSWORD',
    ]);
    expect(status(await edit(second.id, { version: 1, login: 'boss' }))).toEqual([
      403,
      'PASSWORD_CONFIRMATION_REQUIRED',
    ]);
    expect(status(await edit(second.id, { version: 1, permissionSetIds: [sets.seller] }))).toEqual([
      403,
      'PASSWORD_CONFIRMATION_REQUIRED',
    ]);
    // A stale version answers CONFLICT before any confirmation.
    expect(status(await edit(second.id, { version: 7, login: 'boss' }))).toEqual([409, 'CONFLICT']);
    expect([row(mechanic.id).version, row(second.id).version]).toEqual([1, 1]);

    expect(card(await edit(mechanic.id, { ...give, callerPassword: TEST_PASSWORD })).version).toBe(
      2,
    );
    expect(
      card(await edit(second.id, { version: 1, login: 'boss', callerPassword: TEST_PASSWORD }))
        .login,
    ).toBe('boss');
    // An owner's name, and a mechanic's login, need none.
    card(await edit(second.id, { version: 2, displayName: 'The Boss' }));
    const plain = await person({ login: 'plain', presets: ['mechanic'] });
    card(await edit(plain.id, { version: 1, login: 'plain.mechanic' }));
  });
});

describe('resetting a password (AUTH-006)', () => {
  it('gives a temporary password, ends every session, and takes a retry with the old version (AC 9)', async () => {
    const mechanic = await person({ login: 'mechanic', presets: ['mechanic'] });
    api.clock.now += 1_000;

    const reset = card(
      await act(mechanic.id, 'reset-password', { version: 1, password: TEMPORARY }),
    );

    expect(reset).toMatchObject({ mustChangePassword: true, version: 2, sessions: [] });
    expect(status(await send(mechanic, 'GET', '/api/v1/services'))).toEqual([
      401,
      'UNAUTHENTICATED',
    ]);
    expect(status((await signIn('mechanic', TEST_PASSWORD)).response)).toEqual([
      401,
      'INVALID_CREDENTIALS',
    ]);
    const signedInAgain = await signIn('mechanic', TEMPORARY);
    expect(sessionSchema.parse(signedInAgain.response.json())).toMatchObject({
      passwordChangeRequired: true,
    });
    expect(auditOf(mechanic.id)).toEqual([
      {
        action: 'user.password_reset',
        actorId: owner.id,
        deviceId: owner.device.id,
        changes: { mustChangePassword: [false, true] },
      },
    ]);

    // Sent again after a lost answer, with the version it read: the user as they are.
    const retried = card(
      await act(mechanic.id, 'reset-password', { version: 1, password: TEMPORARY }),
    );
    expect(retried.version).toBe(2);
    expect(retried.sessions).toHaveLength(1);
    // Another password with the old version is a conflict.
    expect(
      status(await act(mechanic.id, 'reset-password', { version: 1, password: OTHER_TEMPORARY })),
    ).toEqual([409, 'CONFLICT']);
    expect(auditOf(mechanic.id)).toHaveLength(1);
  });

  it("refuses the caller's own password, which they change themselves", async () => {
    expect(
      status(
        await act(owner.id, 'reset-password', {
          version: 1,
          password: TEMPORARY,
          callerPassword: TEST_PASSWORD,
        }),
      ),
    ).toEqual([409, 'OWN_ACCOUNT']);
  });

  it("resets a deactivated user's password, who still can't sign in", async () => {
    const gone = await addUser(db, workshopId, {
      login: 'gone',
      presets: ['mechanic'],
      status: 'deactivated',
    });

    card(await act(gone, 'reset-password', { version: 1, password: TEMPORARY }));

    expect(status((await signIn('gone', TEMPORARY)).response)).toEqual([
      401,
      'INVALID_CREDENTIALS',
    ]);
  });

  it("needs the caller's own password for an owner's, even for a retry, before the retry check", async () => {
    const second = await person({ login: 'second', presets: ['owner'] });
    const request = { version: 1, password: TEMPORARY };

    expect(status(await act(second.id, 'reset-password', request))).toEqual([
      403,
      'PASSWORD_CONFIRMATION_REQUIRED',
    ]);
    card(await act(second.id, 'reset-password', { ...request, callerPassword: TEST_PASSWORD }));

    expect(status(await act(second.id, 'reset-password', request))).toEqual([
      403,
      'PASSWORD_CONFIRMATION_REQUIRED',
    ]);
    expect(
      card(await act(second.id, 'reset-password', { ...request, callerPassword: TEST_PASSWORD }))
        .version,
    ).toBe(2);
    expect(auditOf(second.id).map((entry) => entry.action)).toEqual(['user.password_reset']);
  });

  it('lets exactly one of two owners who reset each other at once go through, and stays set up (AC 10)', async () => {
    const second = await person({ login: 'second', presets: ['owner'] });

    const answers = await Promise.all([
      act(second.id, 'reset-password', {
        version: 1,
        password: TEMPORARY,
        callerPassword: TEST_PASSWORD,
      }),
      act(
        owner.id,
        'reset-password',
        { version: 1, password: OTHER_TEMPORARY, callerPassword: TEST_PASSWORD },
        second,
      ),
    ]);

    expect(answers.map(status).sort()).toEqual([
      [200, 'ok'],
      [401, 'UNAUTHENTICATED'],
    ]);
    expect([row(owner.id).mustChangePassword, row(second.id).mustChangePassword].sort()).toEqual([
      false,
      true,
    ]);
    expect((await api.app.inject({ method: 'GET', url: '/api/v1/setup' })).json()).toMatchObject({
      needed: false,
    });
  });
});

describe('deactivating and reactivating (AUTH-003)', () => {
  it('ends every session and refuses the sign-in, but keeps what names them (AC 6)', async () => {
    const mechanic = await person({
      login: 'mechanic',
      displayName: 'Mark Mechanic',
      presets: ['mechanic'],
    });
    const phone = signedIn(mechanic.id, 'phone');
    const vehicle = addVehicle(db, workshopId, addClient(db, workshopId));
    addReading(db, workshopId, vehicle, mechanic.id, { value: 12_000, takenOn: '2026-12-30' });
    api.clock.now += 1_000;

    const deactivated = card(await act(mechanic.id, 'deactivate', { version: 1 }));

    expect(deactivated).toMatchObject({ status: 'deactivated', version: 2, sessions: [] });
    for (const headers of [mechanic.headers, phone.headers]) {
      expect(status(await send({ headers }, 'GET', '/api/v1/services'))).toEqual([
        401,
        'UNAUTHENTICATED',
      ]);
    }
    expect(db.prepare('SELECT ended_at FROM sessions WHERE user_id = ?').all(mechanic.id)).toEqual([
      { ended_at: api.clock.now },
      { ended_at: api.clock.now },
    ]);
    expect(status((await signIn('mechanic', TEST_PASSWORD)).response)).toEqual([
      401,
      'INVALID_CREDENTIALS',
    ]);
    const readings = await send(owner, 'GET', `/api/v1/vehicles/${vehicle}/readings`);
    expect(readings.json()).toMatchObject({
      readings: [{ authorId: mechanic.id, authorName: 'Mark Mechanic' }],
    });
    expect(activeUsersHolding(db, workshopId, 'readings.create').map((user) => user.id)).toEqual([
      owner.id,
    ]);
    expect(auditOf(mechanic.id)).toEqual([
      {
        action: 'user.deactivated',
        actorId: owner.id,
        deviceId: owner.device.id,
        changes: { status: ['active', 'deactivated'] },
      },
    ]);
  });

  it('expires the unused pairing codes they asked for (AC 6)', async () => {
    const second = await person({ login: 'second', presets: ['owner'] });
    const codes = db.prepare(
      `INSERT INTO pairing_codes (id, workshop_id, kind, code_hash, created_by, issuing_device_id, created_at, expires_at, used_at)
       VALUES (?, ?, 'phone', ?, ?, ?, ?, ?, ?)`,
    );
    const later = api.clock.now + 600_000;
    codes.run(
      'unused',
      workshopId,
      'hash-unused',
      second.id,
      second.device.id,
      api.clock.now,
      later,
      null,
    );
    codes.run(
      'used',
      workshopId,
      'hash-used',
      second.id,
      second.device.id,
      api.clock.now,
      later,
      api.clock.now,
    );
    codes.run(
      'theirs',
      workshopId,
      'hash-theirs',
      owner.id,
      owner.device.id,
      api.clock.now,
      later,
      null,
    );
    api.clock.now += 1_000;

    card(await act(second.id, 'deactivate', { version: 1, callerPassword: TEST_PASSWORD }));

    expect(db.prepare('SELECT id, expires_at FROM pairing_codes ORDER BY id').all()).toEqual([
      { id: 'theirs', expires_at: later },
      { id: 'unused', expires_at: api.clock.now },
      { id: 'used', expires_at: later },
    ]);
  });

  it('brings back the old password but no old session, and answers a retry as the user is (AC 7)', async () => {
    const mechanic = await person({ login: 'mechanic', presets: ['mechanic'] });
    card(await act(mechanic.id, 'deactivate', { version: 1 }));

    // Deactivating again, with the version it read: the user as they are, and nothing recorded.
    expect(card(await act(mechanic.id, 'deactivate', { version: 1 })).version).toBe(2);
    const reactivated = card(await act(mechanic.id, 'reactivate', { version: 2 }));
    expect(card(await act(mechanic.id, 'reactivate', { version: 1 })).version).toBe(3);

    expect(reactivated).toMatchObject({ status: 'active', version: 3 });
    expect(status(await send(mechanic, 'GET', '/api/v1/services'))).toEqual([
      401,
      'UNAUTHENTICATED',
    ]);
    expect((await signIn('mechanic', TEST_PASSWORD)).response.statusCode).toBe(200);
    expect(auditOf(mechanic.id).map((entry) => entry.action)).toEqual([
      'user.deactivated',
      'user.reactivated',
    ]);
    expect(status(await act(mechanic.id, 'deactivate', { version: 1 }))).toEqual([409, 'CONFLICT']);
  });

  it('refuses one’s own account and the last active owner (AC 8)', async () => {
    const second = await person({ login: 'second', presets: ['owner'] });
    // Someone who manages users without the owner preset, as only a test can make.
    const manager = await person({ login: 'manager', permissions: ['users.manage'] });

    expect(status(await act(owner.id, 'deactivate', { version: 1 }))).toEqual([409, 'OWN_ACCOUNT']);
    expect(
      status(
        await act(second.id, 'deactivate', { version: 1, callerPassword: TEST_PASSWORD }, second),
      ),
    ).toEqual([409, 'OWN_ACCOUNT']);
    // Either owner may deactivate the other, once they confirm.
    expect(status(await act(second.id, 'deactivate', { version: 1 }))).toEqual([
      403,
      'PASSWORD_CONFIRMATION_REQUIRED',
    ]);
    card(await act(second.id, 'deactivate', { version: 1, callerPassword: TEST_PASSWORD }));

    const lastOwner = await act(
      owner.id,
      'deactivate',
      {
        version: 1,
        callerPassword: TEST_PASSWORD,
      },
      manager,
    );

    expect(status(lastOwner)).toEqual([409, 'LAST_OWNER']);
    expect(row(owner.id).status).toBe('active');
    expect((await send(owner, 'GET', '/api/v1/users')).statusCode).toBe(200);
  });

  it('lets exactly one of two owners who deactivate each other at once succeed (AC 8)', async () => {
    const second = await person({ login: 'second', presets: ['owner'] });

    const answers = await Promise.all([
      act(second.id, 'deactivate', { version: 1, callerPassword: TEST_PASSWORD }),
      act(owner.id, 'deactivate', { version: 1, callerPassword: TEST_PASSWORD }, second),
    ]);

    expect(answers.map(status).sort()).toEqual([
      [200, 'ok'],
      [401, 'UNAUTHENTICATED'],
    ]);
    expect([row(owner.id).status, row(second.id).status].sort()).toEqual(['active', 'deactivated']);
  });
});

describe('sessions (AUTH-007)', () => {
  it('lists the live ones on the card, and ends one, whose device stays paired (AC 14)', async () => {
    const mechanic = await addUser(db, workshopId, { login: 'mechanic', presets: ['mechanic'] });
    const pc = signedIn(mechanic, 'pc', 'Chrome \u00b7 Windows');
    api.clock.now += 60_000;
    const phone = signedIn(mechanic, 'phone', 'Pixel 8');
    // Ended, and run out: neither is listed.
    const ended = addDevice(db, workshopId);
    openSession(db, { workshopId, userId: mechanic, deviceId: ended.id, endedAt: api.clock.now });
    openSession(db, {
      workshopId,
      userId: mechanic,
      deviceId: ended.id,
      at: api.clock.now - DEFAULT_AUTH_SETTINGS.sessionIdleMs - 1,
    });
    api.clock.now += 60_000;

    const before = card(await send(owner, 'GET', userUrl(mechanic)));
    expect(before.sessions.map((session) => session.device)).toEqual([
      { id: phone.device.id, kind: 'phone', name: 'Pixel 8' },
      { id: pc.device.id, kind: 'pc', name: 'Chrome \u00b7 Windows' },
    ]);
    expect(before.sessions.map((session) => session.current)).toEqual([false, false]);
    expect(before.lastSignInAt).toBe(api.clock.now - 60_000);
    const [phoneSession] = before.sessions;
    if (phoneSession === undefined) throw new Error('No session');

    const url = `${userUrl(mechanic)}/sessions/${phoneSession.id}/end`;
    const after = card(await send(owner, 'POST', url));
    const again = card(await send(owner, 'POST', url));

    expect(after.sessions.map((session) => session.device.id)).toEqual([pc.device.id]);
    expect(again).toEqual(after);
    expect(status(await send(phone, 'GET', '/api/v1/services'))).toEqual([401, 'UNAUTHENTICATED']);
    expect((await send(pc, 'GET', '/api/v1/services')).statusCode).toBe(200);
    expect(auditOf(phoneSession.id)).toEqual([
      { action: 'auth.session_ended', actorId: owner.id, deviceId: owner.device.id, changes: null },
    ]);
    // The phone stays paired: someone may sign in on it.
    expect((await signIn('mechanic', TEST_PASSWORD)).response.statusCode).toBe(200);
  });

  it("marks the caller's own session, and ending it signs them out", async () => {
    const mine = card(await send(owner, 'GET', userUrl(owner.id)));
    const [current] = mine.sessions;
    if (current === undefined) throw new Error('No session');
    expect(current.current).toBe(true);

    card(await send(owner, 'POST', `${userUrl(owner.id)}/sessions/${current.id}/end`));

    expect(status(await send(owner, 'GET', '/api/v1/users'))).toEqual([401, 'UNAUTHENTICATED']);
  });

  it("answers NOT_FOUND for a session that isn't the user's", async () => {
    const mechanic = await person({ login: 'mechanic', presets: ['mechanic'] });
    const [ownerSession] = card(await send(owner, 'GET', userUrl(owner.id))).sessions;

    const response = await send(
      owner,
      'POST',
      `${userUrl(mechanic.id)}/sessions/${ownerSession?.id ?? ''}/end`,
    );

    expect(status(response)).toEqual([404, 'NOT_FOUND']);
    expect((await send(owner, 'GET', '/api/v1/users')).statusCode).toBe(200);
  });
});

function changeOwn(
  who: { readonly headers: Record<string, string> },
  currentPassword: string,
  newPassword: string,
  key = newKey(),
) {
  return send(who, 'POST', '/api/v1/auth/change-password', { currentPassword, newPassword }, key);
}

const NEW_PASSWORD = 'New password 2027';

describe("changing one's own password", () => {
  it('ends the sessions on other devices, keeps this one, and answers a retry with the session (AC 12)', async () => {
    const mechanic = await person({ login: 'mechanic', presets: ['mechanic'] });
    const phone = signedIn(mechanic.id, 'phone');
    api.clock.now += 1_000;
    const key = newKey();

    const changed = await changeOwn(mechanic, TEST_PASSWORD, NEW_PASSWORD, key);

    expect(changed.statusCode).toBe(200);
    expect(sessionSchema.parse(changed.json())).toMatchObject({
      user: { id: mechanic.id, login: 'mechanic' },
      passwordChangeRequired: false,
    });
    expect(status(await send(phone, 'GET', '/api/v1/services'))).toEqual([401, 'UNAUTHENTICATED']);
    expect((await send(mechanic, 'GET', '/api/v1/services')).statusCode).toBe(200);
    expect(await verifyPassword(NEW_PASSWORD, row(mechanic.id).passwordHash)).toBe(true);
    expect(auditOf(mechanic.id)).toEqual([
      {
        action: 'user.password_changed',
        actorId: mechanic.id,
        deviceId: mechanic.device.id,
        changes: null,
      },
    ]);

    // Sent again with its key after a lost answer: the session, and nothing changes.
    const version = row(mechanic.id).version;
    api.clock.now += 1_000;
    const retried = await changeOwn(mechanic, TEST_PASSWORD, NEW_PASSWORD, key);
    expect(retried.json()).toEqual(changed.json());
    expect(row(mechanic.id).version).toBe(version);
    expect(auditOf(mechanic.id)).toHaveLength(1);
    // Operations keep nothing computed from a password.
    expect(db.prepare('SELECT operation, result FROM operations').all()).toEqual([
      { operation: 'change_password', result: JSON.stringify({ userId: mechanic.id }) },
    ]);
  });

  it('refuses a wrong current password, which counts, and the same password again', async () => {
    // Whose password is still the old one, with the fields swapped.
    expect(status(await changeOwn(owner, NEW_PASSWORD, TEST_PASSWORD))).toEqual([
      403,
      'WRONG_PASSWORD',
    ]);
    expect(status(await changeOwn(owner, TEST_PASSWORD, TEST_PASSWORD))).toEqual([
      422,
      'SAME_PASSWORD',
    ]);
    // As it shows: the same in another Unicode form is the same password.
    const composed = await person({ login: 'composed', password: 'Caf\u00e9 au lait 1' });
    expect(
      status(await changeOwn(composed, 'Caf\u00e9 au lait 1', 'Cafe\u0301 au lait 1')),
    ).toEqual([422, 'SAME_PASSWORD']);
    expect(row(owner.id).version).toBe(1);
    expect(auditOf(owner.id)).toEqual([]);

    // The wrong one counted: four more, and even the right one waits.
    for (let i = 0; i < 4; i += 1) {
      expect(status(await changeOwn(owner, NEW_PASSWORD, TEST_PASSWORD))).toEqual([
        403,
        'WRONG_PASSWORD',
      ]);
    }
    expect(status(await changeOwn(owner, TEST_PASSWORD, NEW_PASSWORD))).toEqual([
      429,
      'RATE_LIMITED',
    ]);
  });

  it("takes the key as the user's: another user's request with it on the same PC is no retry", async () => {
    const mechanic = await person({ login: 'mechanic', presets: ['mechanic'] });
    const onMechanicsPc = sharing(mechanic.device, owner.id);
    const key = newKey();
    expect((await changeOwn(mechanic, TEST_PASSWORD, NEW_PASSWORD, key)).statusCode).toBe(200);

    const reused = await changeOwn(onMechanicsPc, TEST_PASSWORD, 'Another password 2027', key);

    expect(status(reused)).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
    expect(row(owner.id).version).toBe(1);
    expect(await verifyPassword(TEST_PASSWORD, row(owner.id).passwordHash)).toBe(true);
    expect(auditOf(owner.id)).toEqual([]);
  });

  it('clears a temporary password, and records that it was one', async () => {
    const mechanic = await person({
      login: 'mechanic',
      presets: ['mechanic'],
      mustChangePassword: true,
    });

    const changed = await changeOwn(mechanic, TEST_PASSWORD, NEW_PASSWORD);

    expect(sessionSchema.parse(changed.json())).toMatchObject({ passwordChangeRequired: false });
    expect(row(mechanic.id).mustChangePassword).toBe(false);
    expect(auditOf(mechanic.id)).toEqual([
      expect.objectContaining({
        action: 'user.password_changed',
        changes: { mustChangePassword: [true, false] },
      }),
    ]);
  });

  it("answers SETUP_REQUIRED on a new server, whose owner's password the setup chooses (AC 13)", async () => {
    const fresh = await buildFreshTestApi();
    try {
      const cookie = await signedInAsDefaultOwner(fresh);

      const response = await fresh.app.inject({
        method: 'POST',
        url: '/api/v1/auth/change-password',
        headers: { cookie, 'idempotency-key': 'first-change' },
        payload: { currentPassword: 'admin', newPassword: NEW_PASSWORD },
      });

      expect(status(response)).toEqual([409, 'SETUP_REQUIRED']);
      const setup = await fresh.app.inject({ method: 'GET', url: '/api/v1/setup' });
      expect(setup.json()).toMatchObject({ needed: true });
    } finally {
      await fresh.app.close();
    }
  });
});

describe('the one limit on wrong passwords (AC 4)', () => {
  it("counts those typed to change one's own and to confirm together, for the user, but no missing one", async () => {
    const mechanic = await addUser(db, workshopId, { login: 'mechanic', presets: ['mechanic'] });
    const give = (who: { readonly headers: Record<string, string> }, callerPassword?: string) =>
      edit(
        mechanic,
        {
          version: 1,
          permissionSetIds: [sets.owner],
          ...(callerPassword !== undefined && { callerPassword }),
        },
        who,
      );

    // Asked for and not given: no guess.
    for (let i = 0; i < 6; i += 1) {
      expect(status(await give(owner))).toEqual([403, 'PASSWORD_CONFIRMATION_REQUIRED']);
    }
    for (let i = 0; i < 3; i += 1) {
      expect(status(await changeOwn(owner, 'not mine', NEW_PASSWORD))).toEqual([
        403,
        'WRONG_PASSWORD',
      ]);
    }
    for (let i = 0; i < 2; i += 1) {
      expect(status(await give(owner, 'not mine'))).toEqual([403, 'WRONG_PASSWORD']);
    }

    // From another device too: the count is the user's.
    const elsewhere = signedIn(owner.id);
    const limited = await give(elsewhere, TEST_PASSWORD);
    expect(status(limited)).toEqual([429, 'RATE_LIMITED']);
    expect(limited.headers['retry-after']).toBe('900');
    expect(status(await changeOwn(elsewhere, TEST_PASSWORD, NEW_PASSWORD))).toEqual([
      429,
      'RATE_LIMITED',
    ]);
    expect(row(mechanic).version).toBe(1);

    api.clock.now += 15 * 60_000;
    expect(card(await give(elsewhere, TEST_PASSWORD)).version).toBe(2);
  });

  it("leaves the owner's confirmations on a shared PC working, whatever another user gets wrong there", async () => {
    const mechanic = await person({ login: 'mechanic', presets: ['mechanic'] });
    const onOwnersPc = sharing(owner.device, mechanic.id);
    for (let i = 0; i < 5; i += 1) {
      expect(status(await changeOwn(onOwnersPc, 'not mine', NEW_PASSWORD))).toEqual([
        403,
        'WRONG_PASSWORD',
      ]);
    }

    // The mechanic waits, wherever they are signed in.
    expect(status(await changeOwn(onOwnersPc, TEST_PASSWORD, NEW_PASSWORD))).toEqual([
      429,
      'RATE_LIMITED',
    ]);
    expect(status(await changeOwn(mechanic, TEST_PASSWORD, NEW_PASSWORD))).toEqual([
      429,
      'RATE_LIMITED',
    ]);
    // The owner, on that PC, confirms as before.
    const clerk = await addUser(db, workshopId, { login: 'clerk', presets: ['receptionist'] });
    const given = await edit(clerk, {
      version: 1,
      permissionSetIds: [sets.owner],
      callerPassword: TEST_PASSWORD,
    });
    expect(card(given).version).toBe(2);
  });

  it('stops a device after twenty wrong passwords, whoever typed them there', async () => {
    const sharers = [];
    for (const login of ['one', 'two', 'three', 'four']) {
      const mechanic = await person({ login: `mechanic.${login}`, presets: ['mechanic'] });
      sharers.push(sharing(owner.device, mechanic.id));
    }
    for (const sharer of sharers) {
      for (let i = 0; i < 5; i += 1) {
        expect(status(await changeOwn(sharer, 'not mine', NEW_PASSWORD))).toEqual([
          403,
          'WRONG_PASSWORD',
        ]);
      }
    }

    // The owner, who got none wrong, waits on that PC, and nowhere else.
    const limited = await changeOwn(owner, TEST_PASSWORD, NEW_PASSWORD);
    expect(status(limited)).toEqual([429, 'RATE_LIMITED']);
    expect(limited.headers['retry-after']).toBe('900');
    const ownerElsewhere = signedIn(owner.id);
    expect((await changeOwn(ownerElsewhere, TEST_PASSWORD, NEW_PASSWORD)).statusCode).toBe(200);
  });
});

describe('activeUsersHolding (AC 17)', () => {
  it('lists the active users whose sets give the code, in name order', async () => {
    const mechanic = await addUser(db, workshopId, {
      login: 'mechanic',
      displayName: 'Anton Mechanic',
      presets: ['mechanic'],
    });
    await addUser(db, workshopId, {
      login: 'gone',
      displayName: 'Boris Gone',
      presets: ['mechanic'],
      status: 'deactivated',
    });
    await addUser(db, workshopId, { login: 'seller', displayName: 'Sergey', presets: ['seller'] });
    const otherWorkshop = addWorkshop(db, 'Other workshop');
    await addUser(db, otherWorkshop, { login: 'stranger', presets: ['mechanic'] });

    expect(activeUsersHolding(db, workshopId, 'readings.create')).toEqual([
      { id: mechanic, displayName: 'Anton Mechanic' },
      { id: owner.id, displayName: 'Olga Owner' },
    ]);

    card(await edit(mechanic, { version: 1, permissionSetIds: [sets.seller] }));

    expect(activeUsersHolding(db, workshopId, 'readings.create')).toEqual([
      { id: owner.id, displayName: 'Olga Owner' },
    ]);
  });

  it('counts the codes sets imply: finance reads work orders through work_orders.read_all', async () => {
    const finance = await addUser(db, workshopId, {
      login: 'finance',
      displayName: 'Fedor Finance',
      presets: ['finance'],
    });
    const reader = await addUser(db, workshopId, {
      login: 'reader',
      displayName: 'Roman Reader',
      permissions: ['work_orders.read_all'],
    });
    await addUser(db, workshopId, { login: 'seller', displayName: 'Sergey', presets: ['seller'] });

    expect(activeUsersHolding(db, workshopId, 'work_orders.read')).toEqual([
      { id: finance, displayName: 'Fedor Finance' },
      { id: owner.id, displayName: 'Olga Owner' },
      { id: reader, displayName: 'Roman Reader' },
    ]);
  });
});

describe('the lists', () => {
  it('list the active users or the deactivated ones in name order, with the last sign-in', async () => {
    const yolka = await addUser(db, workshopId, {
      // A name with Yo sorts as with Ye, as every name key does: after Yelena.
      login: 'yolka',
      displayName: '\u0401\u043b\u043a\u0430',
      presets: ['seller'],
    });
    const yelena = await addUser(db, workshopId, {
      login: 'yelena',
      displayName: '\u0415\u043b\u0435\u043d\u0430',
      presets: ['finance'],
    });
    const anna = await addUser(db, workshopId, { login: 'anna', displayName: 'anna' });
    const gone = await addUser(db, workshopId, { login: 'gone', status: 'deactivated' });
    signedIn(anna);
    api.clock.now += 5_000;
    signedIn(anna);

    const active = userList.parse((await send(owner, 'GET', '/api/v1/users')).json()).users;
    const deactivated = userList.parse(
      (await send(owner, 'GET', '/api/v1/users?deactivated=true')).json(),
    ).users;

    expect(active.map((user) => user.id)).toEqual([anna, owner.id, yelena, yolka]);
    expect(active.find((user) => user.id === anna)?.lastSignInAt).toBe(api.clock.now);
    expect(active.find((user) => user.id === yolka)?.lastSignInAt).toBeNull();
    expect(deactivated.map((user) => user.id)).toEqual([gone]);
  });

  it("list the sets: the presets as the release defines them, then the workshop's by name, with their holders", async () => {
    const zeta = addPermissionSet(db, workshopId, {
      name: 'Zeta',
      // A code this release doesn't know, as a newer one may have written, is left out.
      permissions: ['clients.read', 'future.code', 'scan.resolve'],
    });
    const alpha = addPermissionSet(db, workshopId, {
      name: 'alpha',
      permissions: ['readings.lower'],
    });
    const boris = await addUser(db, workshopId, {
      login: 'boris',
      displayName: 'Boris',
      presets: ['finance'],
      permissionSetIds: [zeta],
      status: 'deactivated',
    });
    const anna = await addUser(db, workshopId, {
      login: 'anna',
      displayName: 'Anna',
      permissionSetIds: [zeta],
    });

    const { sets: listed } = permissionSetList.parse(
      (await send(owner, 'GET', '/api/v1/permission-sets')).json(),
    );

    expect(listed.map((set) => set.preset ?? set.name)).toEqual([...PRESETS, 'alpha', 'Zeta']);
    expect(listed.find((set) => set.preset === 'finance')).toEqual({
      id: sets.finance,
      preset: 'finance',
      name: null,
      // As given, never with what they imply, such as work_orders.read.
      permissions: [...presetPermissions('finance')],
      holders: [{ id: boris, displayName: 'Boris', status: 'deactivated' }],
      version: 1,
    });
    expect(listed.find((set) => set.id === zeta)).toMatchObject({
      permissions: ['scan.resolve', 'clients.read'],
      holders: [
        { id: anna, displayName: 'Anna', status: 'active' },
        { id: boris, displayName: 'Boris', status: 'deactivated' },
      ],
    });
    expect(listed.find((set) => set.id === alpha)?.holders).toEqual([]);
    expect(listed.find((set) => set.preset === 'owner')?.holders).toEqual([
      { id: owner.id, displayName: 'Olga Owner', status: 'active' },
    ]);
  });
});

describe('another workshop (AC 21)', () => {
  it('never shows its users or sets, and answers NOT_FOUND for every route naming its user', async () => {
    const otherWorkshop = addWorkshop(db, 'Other workshop');
    const stranger = await addUser(db, otherWorkshop, { login: 'stranger', presets: ['mechanic'] });
    const theirSet = addPermissionSet(db, otherWorkshop, { name: 'Theirs' });
    const theirDevice = addDevice(db, otherWorkshop);
    openSession(db, { workshopId: otherWorkshop, userId: stranger, deviceId: theirDevice.id });
    const [sessionRow] = db
      .prepare<[string], { id: string }>('SELECT id FROM sessions WHERE user_id = ?')
      .all(stranger);

    for (const response of [
      await send(owner, 'GET', userUrl(stranger)),
      await edit(stranger, { version: 1, displayName: 'Mine now' }),
      await act(stranger, 'reset-password', { version: 1, password: TEMPORARY }),
      await act(stranger, 'deactivate', { version: 1 }),
      await act(stranger, 'reactivate', { version: 1 }),
      await send(owner, 'POST', `${userUrl(stranger)}/sessions/${sessionRow?.id ?? ''}/end`),
    ]) {
      expect(status(response)).toEqual([404, 'NOT_FOUND']);
    }
    expect(status(await create(newUser({ permissionSetIds: [theirSet] })))).toEqual([
      422,
      'PERMISSION_SET_NOT_FOUND',
    ]);
    const listed = [
      ...userList.parse((await send(owner, 'GET', '/api/v1/users')).json()).users,
      ...userList.parse((await send(owner, 'GET', '/api/v1/users?deactivated=true')).json()).users,
    ];
    expect(listed.map((user) => user.id)).toEqual([owner.id]);
    const { sets: listedSets } = permissionSetList.parse(
      (await send(owner, 'GET', '/api/v1/permission-sets')).json(),
    );
    expect(listedSets.map((set) => set.id)).not.toContain(theirSet);
    expect(row(stranger).version).toBe(1);
  });
});

describe('the audit log (AC 19)', () => {
  it('holds no password, hash, login or display name of any change of users', async () => {
    const created = card(
      await create(newUser({ login: 'Secret.Login', displayName: 'Secret Name' })),
    );
    card(
      await edit(created.id, {
        version: 1,
        login: 'other.secret.login',
        displayName: 'Other Secret Name',
        permissionSetIds: [sets.owner],
        callerPassword: TEST_PASSWORD,
      }),
    );
    card(
      await act(created.id, 'reset-password', {
        version: 2,
        password: OTHER_TEMPORARY,
        callerPassword: TEST_PASSWORD,
      }),
    );
    card(await act(created.id, 'deactivate', { version: 3, callerPassword: TEST_PASSWORD }));
    card(await act(created.id, 'reactivate', { version: 4, callerPassword: TEST_PASSWORD }));
    await send(
      owner,
      'POST',
      '/api/v1/auth/change-password',
      { currentPassword: TEST_PASSWORD, newPassword: 'Owner secret 2027' },
      newKey(),
    );

    const log = JSON.stringify(db.prepare('SELECT * FROM audit_log').all());
    const hashes = db
      .prepare<[], { password_hash: string }>('SELECT password_hash FROM users')
      .all();
    for (const secret of [
      'secret',
      'Secret',
      TEMPORARY,
      OTHER_TEMPORARY,
      TEST_PASSWORD,
      'Owner secret 2027',
      'scrypt',
      ...hashes.map((each) => each.password_hash),
    ]) {
      expect(log).not.toContain(secret);
    }
    expect(JSON.stringify(db.prepare('SELECT * FROM operations').all())).not.toMatch(
      /secret|scrypt/i,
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

  it("add each preset's set once, as the setup does, which users with the preset hold", async () => {
    // A workshop whose mechanic is added before the presets' rows: addUser makes theirs.
    const other = addWorkshop(db, 'Factory workshop');
    const mechanicId = await addUser(db, other, { login: 'mechanic', presets: ['mechanic'] });
    const mechanicSets = ormOf(db)
      .select({ id: schema.userPermissionSets.permissionSetId })
      .from(schema.userPermissionSets)
      .where(eq(schema.userPermissionSets.userId, mechanicId))
      .all();

    const first = addPresetSets(db, other);
    const again = addPresetSets(db, other);

    expect(again).toEqual(first);
    expect(Object.keys(again)).toEqual([...PRESETS]);
    const presets = ormOf(db)
      .select({ preset: schema.permissionSets.preset })
      .from(schema.permissionSets)
      .where(
        and(eq(schema.permissionSets.workshopId, other), isNotNull(schema.permissionSets.preset)),
      )
      .all();
    expect(presets.map((each) => each.preset).sort()).toEqual([...PRESETS].sort());
    // The row addUser made stayed the mechanic preset's.
    expect(mechanicSets).toEqual([{ id: again.mechanic }]);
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

  it('open a session on a named device, last used and ended when given', async () => {
    const mechanicId = await addUser(db, workshopId, { login: 'mechanic', presets: ['mechanic'] });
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
