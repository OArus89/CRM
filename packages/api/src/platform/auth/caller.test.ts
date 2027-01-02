import { ormOf, schema, type Sqlite } from '@motoservice/db';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  addDevice,
  addUser,
  addWorkshop,
  migratedDatabase,
  openSession,
  TEST_NOW,
  TEST_PASSWORD,
  type TestDevice,
} from '../../testing.ts';
import { PERMISSIONS, presetPermissions } from '@motoservice/domain';
import {
  authenticate,
  DEFAULT_AUTH_SETTINGS,
  pairedDevice,
  permissionsOf,
  signIn,
  signOut,
  type Caller,
  type Device,
} from './caller.ts';

const MINUTE = 60_000;
const SETTINGS = { sessionIdleMs: 60 * MINUTE, sessionMaxMs: 8 * 60 * MINUTE };

async function world() {
  const db = migratedDatabase();
  const workshopId = addWorkshop(db);
  const device = addDevice(db, workshopId);
  const userId = await addUser(db, workshopId, { login: 'Ivan', presets: ['mechanic'] });
  const token = openSession(db, { workshopId, userId, deviceId: device.id }, SETTINGS);
  return { db, workshopId, device, userId, token };
}

function paired(db: Sqlite, device: TestDevice): Device {
  const row = pairedDevice(db, device.credential);
  if (row === undefined) throw new Error('The device is not paired');
  return row;
}

function signedIn(result: ReturnType<typeof authenticate>): Caller {
  if (result.kind !== 'signed-in') throw new Error(`Not signed in: ${result.kind}`);
  return result.caller;
}

function auditActions(db: Sqlite): string[] {
  return ormOf(db)
    .select({ action: schema.auditLog.action })
    .from(schema.auditLog)
    .all()
    .map((row) => row.action);
}

describe('authenticate', () => {
  it('knows a user signed in on a paired device, with their permissions', async () => {
    const { db, workshopId, device, userId, token } = await world();

    const caller = signedIn(
      authenticate(
        db,
        { device: device.credential, session: token, inHeaders: true },
        TEST_NOW,
        SETTINGS,
      ),
    );

    expect(caller).toMatchObject({
      workshopId,
      device: { id: device.id, kind: 'pc' },
      user: { id: userId, login: 'ivan', displayName: 'Ivan' },
    });
    expect([...caller.permissions].sort()).toEqual([...presetPermissions('mechanic')].sort());
  });

  it('knows no device for a missing, unknown or revoked credential', async () => {
    const { db, workshopId, token } = await world();
    const revoked = addDevice(db, workshopId, { revokedAt: TEST_NOW - MINUTE });

    for (const device of [undefined, 'not-a-credential', revoked.credential]) {
      expect(
        authenticate(db, { device, session: token, inHeaders: true }, TEST_NOW, SETTINGS),
      ).toEqual({ kind: 'unpaired' });
    }
  });

  it("ends a session after a time unused, at its limit, on sign-out, on another device, and with its user's deactivation", async () => {
    const { db, workshopId, device, userId, token } = await world();
    const other = addDevice(db, workshopId);
    const at = (now: number, credential = device.credential) =>
      authenticate(db, { device: credential, session: token, inHeaders: true }, now, SETTINGS).kind;

    expect(at(TEST_NOW + SETTINGS.sessionIdleMs - 1)).toBe('signed-in');
    expect(at(TEST_NOW, other.credential)).toBe('signed-out');
    // Used just now, so only the absolute limit ends it.
    expect(at(TEST_NOW + SETTINGS.sessionIdleMs * 2 - 2)).toBe('signed-in');
    expect(at(TEST_NOW + SETTINGS.sessionMaxMs)).toBe('signed-out');

    const fresh = openSession(db, { workshopId, userId, deviceId: device.id }, SETTINGS);
    const freshAt = (now: number) =>
      authenticate(
        db,
        { device: device.credential, session: fresh, inHeaders: true },
        now,
        SETTINGS,
      ).kind;
    expect(freshAt(TEST_NOW + SETTINGS.sessionIdleMs)).toBe('signed-out');

    const third = openSession(db, { workshopId, userId, deviceId: device.id }, SETTINGS);
    const credentials = { device: device.credential, session: third, inHeaders: true };
    signOut(db, signedIn(authenticate(db, credentials, TEST_NOW, SETTINGS)), TEST_NOW);
    expect(authenticate(db, credentials, TEST_NOW, SETTINGS).kind).toBe('signed-out');

    const fourth = openSession(db, { workshopId, userId, deviceId: device.id }, SETTINGS);
    ormOf(db)
      .update(schema.users)
      .set({ status: 'deactivated' })
      .where(eq(schema.users.id, userId))
      .run();
    expect(
      authenticate(
        db,
        { device: device.credential, session: fourth, inHeaders: true },
        TEST_NOW,
        SETTINGS,
      ).kind,
    ).toBe('signed-out');
  });

  it('writes when a session and its device were last used at most once a minute', async () => {
    const { db, device, token } = await world();
    const lastSeen = () => ({
      session: ormOf(db).select().from(schema.sessions).get()?.lastSeenAt,
      device: ormOf(db).select().from(schema.devices).where(eq(schema.devices.id, device.id)).get()
        ?.lastSeenAt,
    });
    const use = (now: number) =>
      authenticate(
        db,
        { device: device.credential, session: token, inHeaders: true },
        now,
        SETTINGS,
      );

    use(TEST_NOW + 1_000);
    expect(lastSeen()).toEqual({ session: TEST_NOW, device: TEST_NOW + 1_000 });
    use(TEST_NOW + 30_000);
    expect(lastSeen()).toEqual({ session: TEST_NOW, device: TEST_NOW + 1_000 });
    use(TEST_NOW + MINUTE + 1_000);
    expect(lastSeen()).toEqual({
      session: TEST_NOW + MINUTE + 1_000,
      device: TEST_NOW + MINUTE + 1_000,
    });
  });
});

describe('permissionsOf', () => {
  it("gives the owner every permission, and joins a user's sets", async () => {
    const db = migratedDatabase();
    const workshopId = addWorkshop(db);
    const owner = await addUser(db, workshopId, { login: 'owner', presets: ['owner'] });
    const both = await addUser(db, workshopId, {
      login: 'both',
      presets: ['mechanic'],
      permissions: ['devices.manage'],
    });

    expect([...permissionsOf(db, workshopId, owner)].sort()).toEqual([...PERMISSIONS].sort());
    expect([...permissionsOf(db, workshopId, both)].sort()).toEqual(
      [...presetPermissions('mechanic'), 'devices.manage'].sort(),
    );
  });

  it('adds the codes that the codes held imply: reading every work order reads work orders', async () => {
    const db = migratedDatabase();
    const workshopId = addWorkshop(db);
    const finance = await addUser(db, workshopId, { login: 'finance', presets: ['finance'] });
    const custom = await addUser(db, workshopId, {
      login: 'custom',
      permissions: ['work_orders.read_all'],
    });

    expect(permissionsOf(db, workshopId, finance).has('work_orders.read')).toBe(true);
    expect([...permissionsOf(db, workshopId, custom)].sort()).toEqual([
      'work_orders.read',
      'work_orders.read_all',
    ]);
  });

  it('grants nothing for a preset or a permission this release does not know', async () => {
    const db = migratedDatabase();
    const workshopId = addWorkshop(db);
    const userId = await addUser(db, workshopId, {
      login: 'from-the-future',
      permissions: ['work_orders.teleport'],
    });
    ormOf(db)
      .insert(schema.permissionSets)
      .values({ id: 'future-preset', workshopId, preset: 'warlock', createdAt: 0, updatedAt: 0 })
      .run();
    ormOf(db)
      .insert(schema.userPermissionSets)
      .values({ workshopId, userId, permissionSetId: 'future-preset' })
      .run();

    expect([...permissionsOf(db, workshopId, userId)]).toEqual([]);
  });
});

describe('signIn', () => {
  it('opens a session for the right password, whatever the case of the login', async () => {
    const { db, device, userId } = await world();
    const deviceRow = paired(db, device);

    const result = await signIn(
      db,
      { kind: 'paired', device: deviceRow },
      { login: ' IVAN ', password: TEST_PASSWORD },
      TEST_NOW,
      SETTINGS,
    );

    if (result.kind !== 'signed-in') throw new Error('Refused');
    expect(result.caller.user.id).toBe(userId);
    expect(result.caller.session.expiresAt).toBe(TEST_NOW + SETTINGS.sessionMaxMs);
    expect(
      authenticate(
        db,
        { device: device.credential, session: result.token, inHeaders: true },
        TEST_NOW,
        SETTINGS,
      ).kind,
    ).toBe('signed-in');
    expect(auditActions(db)).toEqual(['auth.signed_in']);
  });

  it('refuses a wrong password, an unknown login and a deactivated user alike, and logs each', async () => {
    const { db, workshopId, device, userId } = await world();
    const goneId = await addUser(db, workshopId, { login: 'gone', status: 'deactivated' });
    const deviceRow = paired(db, device);
    const sessionsBefore = ormOf(db).select().from(schema.sessions).all().length;

    for (const attempt of [
      { login: 'ivan', password: 'wrong' },
      { login: 'nobody', password: TEST_PASSWORD },
      { login: 'gone', password: TEST_PASSWORD },
    ]) {
      expect(
        await signIn(db, { kind: 'paired', device: deviceRow }, attempt, TEST_NOW, SETTINGS),
      ).toEqual({ kind: 'refused' });
    }

    expect(ormOf(db).select().from(schema.sessions).all()).toHaveLength(sessionsBefore);
    expect(auditActions(db)).toEqual(Array(3).fill('auth.sign_in_refused'));
    const entries = ormOf(db).select().from(schema.auditLog).all();
    // Nobody is the actor: whoever typed the password is unknown. The account tried is the entity,
    // or the device, when no account has that login.
    expect(
      entries.map((entry) => [entry.actorId, entry.deviceId, entry.entityType, entry.entityId]),
    ).toEqual([
      [null, deviceRow.id, 'user', userId],
      [null, deviceRow.id, 'device', deviceRow.id],
      [null, deviceRow.id, 'user', goneId],
    ]);
    const logged = JSON.stringify(ormOf(db).select().from(schema.auditLog).all());
    expect(logged).not.toContain('wrong');
    expect(logged).not.toContain('nobody');
  });

  it('refuses a user deactivated while their password was being checked', async () => {
    const { db, device, userId } = await world();
    const deviceRow = paired(db, device);

    const pending = signIn(
      db,
      { kind: 'paired', device: deviceRow },
      { login: 'ivan', password: TEST_PASSWORD },
      TEST_NOW,
      SETTINGS,
    );
    ormOf(db)
      .update(schema.users)
      .set({ status: 'deactivated' })
      .where(eq(schema.users.id, userId))
      .run();

    expect(await pending).toEqual({ kind: 'refused' });
  });

  it('refuses a password changed while it was being checked', async () => {
    const { db, device, userId } = await world();
    const deviceRow = paired(db, device);

    const pending = signIn(
      db,
      { kind: 'paired', device: deviceRow },
      { login: 'ivan', password: TEST_PASSWORD },
      TEST_NOW,
      SETTINGS,
    );
    ormOf(db)
      .update(schema.users)
      .set({ passwordHash: 'another hash' })
      .where(eq(schema.users.id, userId))
      .run();

    expect(await pending).toEqual({ kind: 'refused' });
    expect(auditActions(db)).toEqual(['auth.sign_in_refused']);
  });
});

describe('signIn in a browser that is not paired', () => {
  const NEW_PC = { kind: 'new-pc', name: 'Chrome · Windows' } as const;

  it('pairs it as a PC, with a credential of its own, and opens a session on it', async () => {
    const { db, workshopId, userId } = await world();
    const before = ormOf(db).select().from(schema.devices).all().length;

    const result = await signIn(
      db,
      NEW_PC,
      { login: 'ivan', password: TEST_PASSWORD },
      TEST_NOW,
      SETTINGS,
    );

    if (result.kind !== 'signed-in' || result.deviceCredential === undefined) {
      throw new Error('No PC paired');
    }
    const device = paired(db, { id: result.caller.device.id, credential: result.deviceCredential });
    expect(device).toMatchObject({
      id: result.caller.device.id,
      workshopId,
      kind: 'pc',
      name: 'Chrome · Windows',
      // Its user signed in on it.
      lastSeenAt: TEST_NOW,
      createdAt: TEST_NOW,
      revokedAt: null,
    });
    expect(ormOf(db).select().from(schema.devices).all()).toHaveLength(before + 1);
    expect(result.caller).toMatchObject({ workshopId, user: { id: userId } });
    expect(
      authenticate(
        db,
        { device: result.deviceCredential, session: result.token, inHeaders: false },
        TEST_NOW,
        SETTINGS,
      ).kind,
    ).toBe('signed-in');
    const entries = ormOf(db).select().from(schema.auditLog).all();
    expect(entries.map((entry) => [entry.action, entry.actorId, entry.deviceId])).toEqual([
      ['device.paired', userId, device.id],
      ['auth.signed_in', userId, device.id],
    ]);
  });

  it('pairs nothing when the sign-in is refused, and logs it against the workshop or the account', async () => {
    const { db, workshopId, userId } = await world();
    const before = ormOf(db).select().from(schema.devices).all().length;

    for (const attempt of [
      { login: 'ivan', password: 'wrong' },
      { login: 'nobody', password: TEST_PASSWORD },
    ]) {
      expect(await signIn(db, NEW_PC, attempt, TEST_NOW, SETTINGS)).toEqual({ kind: 'refused' });
    }

    expect(ormOf(db).select().from(schema.devices).all()).toHaveLength(before);
    const entries = ormOf(db).select().from(schema.auditLog).all();
    expect(
      entries.map((entry) => [entry.action, entry.deviceId, entry.entityType, entry.entityId]),
    ).toEqual([
      ['auth.sign_in_refused', null, 'user', userId],
      ['auth.sign_in_refused', null, 'workshop', workshopId],
    ]);
    expect(JSON.stringify(entries)).not.toContain('nobody');
  });

  it('refuses every sign-in on a server of more than one workshop, which it could not choose from', async () => {
    const { db } = await world();
    addWorkshop(db, 'Another workshop');
    const before = ormOf(db).select().from(schema.devices).all().length;

    const result = await signIn(
      db,
      NEW_PC,
      { login: 'ivan', password: TEST_PASSWORD },
      TEST_NOW,
      SETTINGS,
    );

    expect(result).toEqual({ kind: 'refused' });
    expect(ormOf(db).select().from(schema.devices).all()).toHaveLength(before);
  });

  it('refuses every sign-in before the setup, when there is no workshop to sign in to', async () => {
    const db = migratedDatabase();

    const result = await signIn(
      db,
      NEW_PC,
      { login: 'ivan', password: TEST_PASSWORD },
      TEST_NOW,
      SETTINGS,
    );

    expect(result).toEqual({ kind: 'refused' });
    expect(ormOf(db).select().from(schema.devices).all()).toHaveLength(0);
    expect(auditActions(db)).toEqual([]);
  });
});

describe('DEFAULT_AUTH_SETTINGS', () => {
  it('ends a session after a working day unused, and a month at most', () => {
    expect(DEFAULT_AUTH_SETTINGS).toEqual({
      sessionIdleMs: 12 * 60 * MINUTE,
      sessionMaxMs: 30 * 24 * 60 * MINUTE,
    });
  });
});
