import {
  closeDatabase,
  openDatabase,
  recordAudit,
  transaction,
  type Sqlite,
} from '@motoservice/db';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../../platform/auth/secrets.ts';
import {
  addDevice,
  addPermissionSet,
  addPresetSets,
  addUser,
  addWorkshop,
  migratedDatabase,
  openSession,
  TEST_NOW,
  TEST_PASSWORD,
} from '../../testing.ts';
import type { CarryOver } from '../../options.ts';
import {
  carryOverOf,
  carryOverOfGoingBack,
  finishGoingBack,
  finishRestore,
  leavesAnOwner,
  type RestoredData,
} from './restore.ts';

const RESTORED_AT = TEST_NOW + 60_000;

let db: Sqlite;
let workshopId: string;
let owner: string;
let frontDesk: string;

beforeEach(async () => {
  db = migratedDatabase();
  workshopId = addWorkshop(db);
  owner = await addUser(db, workshopId, { login: 'owner', presets: ['owner'] });
  frontDesk = addDevice(db, workshopId).id;
});

afterEach(() => {
  closeDatabase(db);
});

/** What no test expects to fail: it fails the test. */
function unexpected(error: unknown): never {
  throw error;
}

/** A restore asked for from the front desk, carrying over CARRY_OVER. */
function restored(carryOver: CarryOver): RestoredData {
  return {
    backup: 'motoservice-2026-12-30T00-00-00.000Z.tar.gz',
    restoredAt: RESTORED_AT,
    requestedBy: { userId: owner, deviceId: frontDesk },
    carryOver: () => carryOver,
    carryOverFailed: unexpected,
  };
}

/** A reader of the database replaced for a finish that must read it no more. */
function readsNothing(): CarryOver {
  throw new Error('The database replaced was read again');
}

/** The changes of the audit entry that marks a finish, which say what became of the accounts. */
function marked(outcome: string): string {
  return JSON.stringify({ carryOver: [null, outcome] });
}

const NOTHING = {
  revokedDevices: [],
  deactivatedUsers: [],
  requestingDevice: null,
  accounts: null,
};

/** A PC paired after the backup was made, as the database the restore replaces knows it. */
const OFFICE = {
  id: 'office-pc',
  kind: 'pc',
  name: 'Office',
  credentialHash: 'hash-office',
  lastSeenAt: TEST_NOW + 30_000,
  createdAt: TEST_NOW + 10_000,
} as const;

function auditRows() {
  return db
    .prepare(
      'SELECT at, action, actor_id, device_id, entity_type, entity_id, changes FROM audit_log',
    )
    .all();
}

function addPairingCode(issuingDeviceId: string, expiresAt: number, usedAt: number | null) {
  db.prepare(
    `INSERT INTO pairing_codes (id, workshop_id, kind, code_hash, created_by, issuing_device_id, created_at, expires_at, used_at)
     VALUES (?, ?, 'pc', ?, ?, ?, ?, ?, ?)`,
  ).run(
    `code-${String(expiresAt)}`,
    workshopId,
    `hash-${String(expiresAt)}`,
    owner,
    issuingDeviceId,
    TEST_NOW,
    expiresAt,
    usedAt,
  );
}

describe('carryOverOf', () => {
  it('lists the devices revoked and the users deactivated, and names the device that asks', async () => {
    const revoked = addDevice(db, workshopId).id;
    db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(TEST_NOW - 1, revoked);
    db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(TEST_NOW + 5, frontDesk);
    const gone = await addUser(db, workshopId, { login: 'gone', status: 'deactivated' });
    const { credential_hash: credentialHash, name } = db
      .prepare('SELECT credential_hash, name FROM devices WHERE id = ?')
      .get(frontDesk) as { credential_hash: string; name: string };

    expect(carryOverOf(db, frontDesk, unexpected)).toEqual({
      revokedDevices: [{ id: revoked, revokedAt: TEST_NOW - 1 }],
      deactivatedUsers: [gone],
      requestingDevice: {
        id: frontDesk,
        kind: 'pc',
        name,
        credentialHash,
        lastSeenAt: TEST_NOW + 5,
        createdAt: TEST_NOW,
      },
      accounts: expect.objectContaining({ workshopId }) as unknown,
    });
    expect(carryOverOf(db, revoked, unexpected).requestingDevice).toBeNull();
    expect(carryOverOf(db, null, unexpected).requestingDevice).toBeNull();
  });

  it("still lists what was taken away when the staff's accounts can't be read, and says why", async () => {
    const revoked = addDevice(db, workshopId, { kind: 'phone', revokedAt: TEST_NOW - 1 }).id;
    const gone = await addUser(db, workshopId, { login: 'gone', status: 'deactivated' });
    // As a newer version that changed one of their tables leaves it, or a damaged page in one.
    db.exec('ALTER TABLE permission_set_permissions RENAME TO permission_set_codes');
    const heard: unknown[] = [];

    const carryOver = carryOverOf(db, frontDesk, (error) => heard.push(error));

    expect(carryOver).toEqual({
      revokedDevices: [{ id: revoked, revokedAt: TEST_NOW - 1 }],
      deactivatedUsers: [gone],
      requestingDevice: expect.objectContaining({ id: frontDesk }) as unknown,
      accounts: null,
    });
    expect(heard).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('permission_set_permissions') as unknown,
      }),
    ]);
  });
});

describe('finishGoingBack', () => {
  const WENT_BACK_AT = TEST_NOW + 120_000;
  const REPLACED = 'backups/database/20261230T120200000Z-1.4.0-restore-a1b2c3.db';

  it('signs everyone out, expires the pairing codes, takes away again what the database it replaced took away, and keeps the devices it paired, once', async () => {
    openSession(db, { workshopId, userId: owner, deviceId: frontDesk });
    addPairingCode(frontDesk, WENT_BACK_AT + 600_000, null);
    const phone = addDevice(db, workshopId, { kind: 'phone' }).id;
    const mechanic = await addUser(db, workshopId, { login: 'mechanic', presets: ['mechanic'] });
    let reads = 0;
    const wentBack = {
      replaced: REPLACED,
      at: WENT_BACK_AT,
      carryOver: () => {
        reads += 1;
        return {
          revokedDevices: [{ id: phone, revokedAt: TEST_NOW + 1_000 }],
          deactivatedUsers: [mechanic],
          accounts: null,
          // The front desk, which the copy knows too, and the office PC, paired since.
          pairedDevices: [{ ...OFFICE, id: frontDesk, credentialHash: 'hash-front-desk' }, OFFICE],
        };
      },
      carryOverFailed: unexpected,
    };

    finishGoingBack(db, wentBack);
    // Signed in since, then run again, as the start after one that stopped part way runs it.
    openSession(db, { workshopId, userId: owner, deviceId: frontDesk, at: WENT_BACK_AT + 1 });
    finishGoingBack(db, wentBack);

    expect(db.prepare('SELECT ended_at FROM sessions ORDER BY created_at').all()).toEqual([
      { ended_at: WENT_BACK_AT },
      { ended_at: null },
    ]);
    expect(db.prepare('SELECT expires_at FROM pairing_codes').all()).toEqual([
      { expires_at: WENT_BACK_AT },
    ]);
    expect(db.prepare('SELECT revoked_at FROM devices WHERE id = ?').get(phone)).toEqual({
      revoked_at: TEST_NOW + 1_000,
    });
    expect(db.prepare('SELECT status FROM users WHERE id = ?').get(mechanic)).toEqual({
      status: 'deactivated',
    });
    expect(
      db
        .prepare(
          'SELECT id, workshop_id, kind, name, credential_hash, last_seen_at, revoked_at, created_at, updated_at FROM devices WHERE id IN (?, ?) ORDER BY created_at',
        )
        .all(frontDesk, OFFICE.id),
    ).toEqual([
      expect.objectContaining({ id: frontDesk, name: 'Test pc', revoked_at: null }),
      {
        id: OFFICE.id,
        workshop_id: workshopId,
        kind: 'pc',
        name: 'Office',
        credential_hash: 'hash-office',
        last_seen_at: TEST_NOW + 30_000,
        revoked_at: null,
        created_at: TEST_NOW + 10_000,
        updated_at: WENT_BACK_AT,
      },
    ]);
    // The server's own work: no user or device asked for it.
    expect(auditRows()).toEqual([
      expect.objectContaining({ action: 'device.revoked', actor_id: null, device_id: null }),
      expect.objectContaining({ action: 'user.deactivated', actor_id: null, device_id: null }),
      expect.objectContaining({
        action: 'device.carried_over',
        actor_id: null,
        device_id: null,
        entity_id: OFFICE.id,
      }),
      {
        at: WENT_BACK_AT,
        action: 'database.went_back',
        actor_id: null,
        device_id: null,
        entity_type: 'database',
        entity_id: REPLACED,
        changes: marked('not-carried-over'),
      },
    ]);
    // Finished, it needs the database it replaced no more.
    expect(reads).toBe(1);
  });
});

describe('finishRestore', () => {
  it('signs everyone out and expires the pairing codes, so that everyone signs in again', () => {
    openSession(db, { workshopId, userId: owner, deviceId: frontDesk });
    addPairingCode(frontDesk, RESTORED_AT + 600_000, null);
    addPairingCode(frontDesk, RESTORED_AT + 600_000 + 1, TEST_NOW);

    finishRestore(db, restored(NOTHING));

    expect(db.prepare('SELECT ended_at FROM sessions').all()).toEqual([{ ended_at: RESTORED_AT }]);
    expect(
      db.prepare('SELECT expires_at, used_at FROM pairing_codes ORDER BY used_at').all(),
    ).toEqual([
      { expires_at: RESTORED_AT, used_at: null },
      // Used already: it stays as it was.
      { expires_at: RESTORED_AT + 600_000 + 1, used_at: TEST_NOW },
    ]);
    expect(auditRows()).toEqual([
      {
        at: RESTORED_AT,
        action: 'backup.restored',
        actor_id: owner,
        device_id: frontDesk,
        entity_type: 'backup',
        entity_id: 'motoservice-2026-12-30T00-00-00.000Z.tar.gz',
        changes: marked('not-carried-over'),
      },
    ]);
  });

  it('takes away again what was taken away since the backup was made, and records each', async () => {
    const phone = addDevice(db, workshopId, { kind: 'phone' }).id;
    const mechanic = await addUser(db, workshopId, { login: 'mechanic', presets: ['mechanic'] });

    finishRestore(
      db,
      restored({
        revokedDevices: [
          { id: phone, revokedAt: TEST_NOW + 1_000 },
          // Paired after the backup was made: the restored database never knew it.
          { id: 'unknown-device', revokedAt: TEST_NOW },
        ],
        deactivatedUsers: [mechanic, 'unknown-user'],
        requestingDevice: null,
        accounts: null,
      }),
    );

    expect(
      db.prepare('SELECT revoked_at, version, updated_at FROM devices WHERE id = ?').get(phone),
    ).toEqual({ revoked_at: TEST_NOW + 1_000, version: 2, updated_at: RESTORED_AT });
    expect(
      db.prepare('SELECT status, version, updated_at FROM users WHERE id = ?').get(mechanic),
    ).toEqual({ status: 'deactivated', version: 2, updated_at: RESTORED_AT });
    expect(auditRows()).toEqual([
      expect.objectContaining({
        action: 'device.revoked',
        entity_type: 'device',
        entity_id: phone,
      }),
      expect.objectContaining({
        action: 'user.deactivated',
        entity_type: 'user',
        entity_id: mechanic,
        changes: JSON.stringify({ status: ['active', 'deactivated'] }),
      }),
      expect.objectContaining({ action: 'backup.restored', actor_id: owner }),
    ]);
  });

  it('leaves a device revoked and a user deactivated in the backup as they were', async () => {
    const phone = addDevice(db, workshopId, { kind: 'phone', revokedAt: TEST_NOW - 5 }).id;
    const gone = await addUser(db, workshopId, { login: 'gone', status: 'deactivated' });

    finishRestore(
      db,
      restored({
        revokedDevices: [{ id: phone, revokedAt: TEST_NOW }],
        deactivatedUsers: [gone],
        requestingDevice: null,
        accounts: null,
      }),
    );

    expect(db.prepare('SELECT revoked_at, version FROM devices WHERE id = ?').get(phone)).toEqual({
      revoked_at: TEST_NOW - 5,
      version: 1,
    });
    expect(db.prepare('SELECT status, version FROM users WHERE id = ?').get(gone)).toEqual({
      status: 'deactivated',
      version: 1,
    });
    expect(auditRows()).toEqual([expect.objectContaining({ action: 'backup.restored' })]);
  });

  it('keeps the device that asked paired when the backup does not know it, and records that', () => {
    finishRestore(db, {
      ...restored({ ...NOTHING, requestingDevice: OFFICE }),
      requestedBy: { userId: owner, deviceId: OFFICE.id },
    });

    expect(
      db
        .prepare(
          'SELECT workshop_id, kind, name, credential_hash, last_seen_at, revoked_at, version, created_at, updated_at FROM devices WHERE id = ?',
        )
        .get(OFFICE.id),
    ).toEqual({
      workshop_id: workshopId,
      kind: 'pc',
      name: 'Office',
      credential_hash: 'hash-office',
      last_seen_at: TEST_NOW + 30_000,
      revoked_at: null,
      version: 1,
      created_at: TEST_NOW + 10_000,
      updated_at: RESTORED_AT,
    });
    expect(auditRows()).toEqual([
      expect.objectContaining({
        action: 'device.carried_over',
        actor_id: owner,
        device_id: OFFICE.id,
        entity_type: 'device',
        entity_id: OFFICE.id,
      }),
      expect.objectContaining({ action: 'backup.restored', device_id: OFFICE.id }),
    ]);
  });

  it('pairs a PC that asked in place of the setup, which no user of the backup asked from', () => {
    const officeNew = { ...OFFICE, lastSeenAt: null, createdAt: TEST_NOW + 50_000 };
    finishRestore(db, {
      ...restored({ ...NOTHING, requestingDevice: officeNew }),
      requestedBy: null,
    });

    expect(
      db
        .prepare(
          'SELECT workshop_id, kind, name, credential_hash, last_seen_at, revoked_at FROM devices WHERE id = ?',
        )
        .get(OFFICE.id),
    ).toEqual({
      workshop_id: workshopId,
      kind: 'pc',
      name: 'Office',
      credential_hash: 'hash-office',
      last_seen_at: null,
      revoked_at: null,
    });
    expect(auditRows()).toEqual([
      expect.objectContaining({
        action: 'device.paired',
        actor_id: null,
        device_id: OFFICE.id,
        entity_type: 'device',
        entity_id: OFFICE.id,
      }),
      expect.objectContaining({ action: 'backup.restored', actor_id: null, device_id: OFFICE.id }),
    ]);
  });

  it('leaves the device that asked as the backup has it, should it know it by its ID or its credential', () => {
    const known = db
      .prepare('SELECT id, name, credential_hash FROM devices WHERE id = ?')
      .get(frontDesk) as { id: string; name: string; credential_hash: string };

    // Known by its ID: as the backup has it, not as the request does.
    finishRestore(
      db,
      restored({ ...NOTHING, requestingDevice: { ...OFFICE, id: frontDesk, name: 'Renamed' } }),
    );
    // Known by its credential under another ID: the same device, which the backup knows.
    finishRestore(db, {
      ...restored({
        ...NOTHING,
        requestingDevice: { ...OFFICE, id: 'other-id', credentialHash: known.credential_hash },
      }),
      restoredAt: RESTORED_AT + 1,
    });

    expect(db.prepare('SELECT id, name, credential_hash FROM devices').all()).toEqual([known]);
    expect(auditRows().map((row) => (row as { action: string }).action)).toEqual([
      'backup.restored',
      'backup.restored',
    ]);
  });

  it('changes nothing more when a start that stopped short runs it again', () => {
    finishRestore(db, restored(NOTHING));
    // Opened since: a second run would end it if it ran again.
    openSession(db, { workshopId, userId: owner, deviceId: frontDesk, at: RESTORED_AT + 1 });

    finishRestore(db, restored(NOTHING));

    expect(db.prepare('SELECT ended_at FROM sessions').all()).toEqual([{ ended_at: null }]);
    expect(auditRows()).toHaveLength(1);
  });

  it('does nothing in a database the backup made before the setup', () => {
    const empty = migratedDatabase();
    try {
      finishRestore(empty, restored(NOTHING));

      expect(empty.prepare('SELECT COUNT(*) AS count FROM audit_log').get()).toEqual({ count: 0 });
    } finally {
      closeDatabase(empty);
    }
  });
});

describe("the carry-over of the staff's accounts (#87)", () => {
  let folder: string;
  let copies: Sqlite[];

  beforeEach(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'motoservice-carry-over-'));
    copies = [];
  });

  afterEach(async () => {
    for (const copy of copies) closeDatabase(copy);
    await rm(folder, { recursive: true, force: true });
  });

  /** The database as it is now, as a backup made now holds it; the database goes on changing. */
  function backupOfNow(): Sqlite {
    const file = path.join(folder, `backup-${String(copies.length)}.db`);
    db.prepare('VACUUM INTO ?').run(file);
    const copy = openDatabase(file);
    copies.push(copy);
    return copy;
  }

  function account(database: Sqlite, id: string) {
    return database
      .prepare<
        [string],
        {
          login: string;
          password_hash: string;
          must_change_password: number;
          status: string;
          version: number;
        }
      >(
        'SELECT login, password_hash, must_change_password, status, version FROM users WHERE id = ?',
      )
      .get(id);
  }

  function setsOf(database: Sqlite, userId: string): string[] {
    return database
      .prepare<[string], { id: string }>(
        'SELECT permission_set_id AS id FROM user_permission_sets WHERE user_id = ? ORDER BY permission_set_id',
      )
      .all(userId)
      .map((row) => row.id);
  }

  function codesOf(database: Sqlite, setId: string): string[] {
    return database
      .prepare<[string], { permission: string }>(
        'SELECT permission FROM permission_set_permissions WHERE permission_set_id = ? ORDER BY permission',
      )
      .all(setId)
      .map((row) => row.permission);
  }

  function entriesOf(database: Sqlite) {
    return database
      .prepare<
        [],
        {
          action: string;
          actor_id: string | null;
          device_id: string | null;
          entity_id: string;
          changes: string | null;
        }
      >('SELECT action, actor_id, device_id, entity_id, changes FROM audit_log ORDER BY at, id')
      .all()
      .map((entry) => ({
        action: entry.action,
        actorId: entry.actor_id,
        deviceId: entry.device_id,
        entityId: entry.entity_id,
        changes: entry.changes === null ? null : (JSON.parse(entry.changes) as unknown),
      }));
  }

  function hashOf(database: Sqlite, id: string): string {
    return account(database, id)?.password_hash ?? '';
  }

  it('brings the passwords, logins and sets changed since, and never gains one (AC 18)', async () => {
    const sets = addPresetSets(db, workshopId);
    const lower = addPermissionSet(db, workshopId, {
      name: 'Lower readings',
      permissions: ['readings.lower', 'vehicles.read'],
    });
    const mechanic = await addUser(db, workshopId, {
      login: 'mechanic',
      presets: ['mechanic'],
      permissionSetIds: [lower],
    });
    const receptionist = await addUser(db, workshopId, {
      login: 'reception',
      presets: ['receptionist'],
    });
    const backup = backupOfNow();
    // Since: the mechanic chose a new password and a new login and lost the set, which lost a
    // code; the receptionist's password was reset, and they gained the mechanic's preset.
    const changed = await hashPassword('New password 2027');
    const reset = await hashPassword('7KQ4-M2XD-9H3B');
    db.prepare("UPDATE users SET password_hash = ?, login = 'mark.m' WHERE id = ?").run(
      changed,
      mechanic,
    );
    db.prepare('DELETE FROM user_permission_sets WHERE user_id = ? AND permission_set_id = ?').run(
      mechanic,
      lower,
    );
    db.prepare(
      "DELETE FROM permission_set_permissions WHERE permission_set_id = ? AND permission = 'readings.lower'",
    ).run(lower);
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(
      reset,
      receptionist,
    );
    db.prepare(
      'INSERT INTO user_permission_sets (workshop_id, user_id, permission_set_id) VALUES (?, ?, ?)',
    ).run(workshopId, receptionist, sets.mechanic);

    const outcome = finishRestore(backup, restored(carryOverOf(db, frontDesk, unexpected)));

    expect(outcome).toBe('carried-over');
    expect(account(backup, mechanic)).toEqual({
      login: 'mark.m',
      password_hash: changed,
      must_change_password: 0,
      status: 'active',
      version: 2,
    });
    // The new password works, and the old one doesn't.
    expect(await verifyPassword('New password 2027', hashOf(backup, mechanic))).toBe(true);
    expect(await verifyPassword(TEST_PASSWORD, hashOf(backup, mechanic))).toBe(false);
    expect(setsOf(backup, mechanic)).toEqual([sets.mechanic]);
    expect(codesOf(backup, lower)).toEqual(['vehicles.read']);
    expect(account(backup, receptionist)).toMatchObject({
      password_hash: reset,
      must_change_password: 1,
    });
    expect(setsOf(backup, receptionist)).toEqual([sets.receptionist]);
    // What the owner who asked holds is as it was.
    expect(account(backup, owner)).toMatchObject({ version: 1, status: 'active' });
    // With no author, and no login or hash in any entry.
    const sorted = (ids: string[]) => [...ids].sort();
    expect(entriesOf(backup)).toEqual([
      {
        action: 'user.permission_sets_changed',
        actorId: null,
        deviceId: null,
        entityId: mechanic,
        changes: { permissionSets: [sorted([sets.mechanic, lower]), [sets.mechanic]] },
      },
      {
        action: 'user.password_carried_over',
        actorId: null,
        deviceId: null,
        entityId: mechanic,
        changes: { mustChangePassword: [false, false] },
      },
      {
        action: 'user.updated',
        actorId: null,
        deviceId: null,
        entityId: mechanic,
        changes: { login: [null, null] },
      },
      {
        action: 'user.password_carried_over',
        actorId: null,
        deviceId: null,
        entityId: receptionist,
        changes: { mustChangePassword: [false, true] },
      },
      {
        action: 'permission_set.updated',
        actorId: null,
        deviceId: null,
        entityId: lower,
        changes: { permissions: [['readings.lower', 'vehicles.read'], ['vehicles.read']] },
      },
      expect.objectContaining({ action: 'backup.restored', actorId: owner }),
    ]);
    expect(JSON.stringify(entriesOf(backup))).not.toMatch(/mark\.m|scrypt/);
    // A second run, as after a start that stopped short, says what the first recorded, changes
    // nothing, and reads nothing of the database replaced, which may have changed since.
    expect(finishRestore(backup, { ...restored(NOTHING), carryOver: readsNothing })).toBe(
      'carried-over',
    );
    expect(entriesOf(backup)).toHaveLength(6);
    expect(entriesOf(backup)[5]?.changes).toEqual({ carryOver: [null, 'carried-over'] });
  });

  it('swaps two logins without a clash, and skips a malformed hash (AC 18)', async () => {
    const anna = await addUser(db, workshopId, { login: 'anna' });
    const boris = await addUser(db, workshopId, { login: 'boris' });
    const backup = backupOfNow();
    db.prepare("UPDATE users SET login = 'swap' WHERE id = ?").run(anna);
    db.prepare("UPDATE users SET login = 'anna' WHERE id = ?").run(boris);
    db.prepare("UPDATE users SET login = 'boris', password_hash = 'scrypt$1$2' WHERE id = ?").run(
      anna,
    );
    const annasHash = account(backup, anna)?.password_hash;

    finishRestore(backup, restored(carryOverOf(db, frontDesk, unexpected)));

    expect([account(backup, anna)?.login, account(backup, boris)?.login]).toEqual([
      'boris',
      'anna',
    ]);
    expect(account(backup, anna)?.password_hash).toBe(annasHash);
    expect(entriesOf(backup).map((entry) => entry.action)).toEqual([
      'user.updated',
      'user.updated',
      'backup.restored',
    ]);
  });

  it('lets the requester keep their status and, of their sets, those the backup has (AC 18)', async () => {
    const sets = addPresetSets(db, workshopId);
    const boss = await addUser(db, workshopId, {
      login: 'boss',
      presets: ['receptionist'],
      status: 'deactivated',
    });
    const backup = backupOfNow();
    // Since: brought back, given the owner preset and a set the backup doesn't know.
    const newer = addPermissionSet(db, workshopId, { name: 'Newer set' });
    db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(boss);
    db.prepare('DELETE FROM user_permission_sets WHERE user_id = ?').run(boss);
    for (const set of [sets.owner, newer]) {
      db.prepare(
        'INSERT INTO user_permission_sets (workshop_id, user_id, permission_set_id) VALUES (?, ?, ?)',
      ).run(workshopId, boss, set);
    }

    finishRestore(backup, {
      ...restored(carryOverOf(db, frontDesk, unexpected)),
      requestedBy: { userId: boss, deviceId: frontDesk },
    });

    expect(account(backup, boss)).toMatchObject({ status: 'active', version: 2 });
    expect(setsOf(backup, boss)).toEqual([sets.owner]);
    expect(entriesOf(backup)[0]).toEqual({
      action: 'user.carried_over',
      actorId: null,
      deviceId: null,
      entityId: boss,
      changes: {
        status: ['deactivated', 'active'],
        permissionSets: [[sets.receptionist], [sets.owner]],
      },
    });
  });

  it('keeps the backup’s owners when no other would be left, and says so (decision 5)', async () => {
    addPresetSets(db, workshopId);
    const backup = backupOfNow();
    // Since: an owner the backup doesn't know deactivated the one it knows.
    const newOwner = await addUser(db, workshopId, { login: 'new-owner', presets: ['owner'] });
    db.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").run(owner);
    const carryOver = carryOverOf(db, frontDesk, unexpected);

    // Asked for now, it is refused.
    expect(leavesAnOwner(backup, carryOver, newOwner)).toBe(false);
    // Still carried out, as when the change came between the request and the restart.
    const outcome = finishRestore(backup, {
      ...restored(carryOver),
      requestedBy: { userId: newOwner, deviceId: frontDesk },
    });

    expect(outcome).toBe('owners-kept');
    expect(account(backup, owner)).toMatchObject({ status: 'active', version: 2 });
    expect(entriesOf(backup).map((entry) => [entry.action, entry.entityId])).toEqual([
      ['user.owner_kept', owner],
      ['backup.restored', 'motoservice-2026-12-30T00-00-00.000Z.tar.gz'],
    ]);
    expect(
      finishRestore(backup, {
        ...restored(carryOver),
        requestedBy: { userId: newOwner, deviceId: frontDesk },
        carryOver: readsNothing,
      }),
    ).toBe('owners-kept');
  });

  it('leaves an owner when the requester is one, or another owner stays (decision 5)', async () => {
    addPresetSets(db, workshopId);
    const second = await addUser(db, workshopId, { login: 'second', presets: ['owner'] });
    const backup = backupOfNow();
    db.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").run(second);

    expect(leavesAnOwner(backup, carryOverOf(db, frontDesk, unexpected), null)).toBe(true);
    db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(second);
    db.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").run(owner);
    // The owner who asks keeps their access, even deactivated since: the restore leaves them.
    expect(leavesAnOwner(backup, carryOverOf(db, frontDesk, unexpected), second)).toBe(true);
    const empty = migratedDatabase();
    copies.push(empty);
    expect(leavesAnOwner(empty, carryOverOf(db, frontDesk, unexpected), null)).toBe(true);
  });

  it("carries nothing over from another workshop's database, or one it can't read (AC 18)", async () => {
    const mechanic = await addUser(db, workshopId, { login: 'mechanic', presets: ['mechanic'] });
    const backup = backupOfNow();
    db.prepare("UPDATE users SET login = 'mark.m' WHERE id = ?").run(mechanic);
    const carryOver = carryOverOf(db, frontDesk, unexpected);
    const accounts = carryOver.accounts;
    if (accounts === null) throw new Error('No accounts');

    const another = finishRestore(backup, {
      ...restored({ ...carryOver, accounts: { ...accounts, workshopId: 'another-workshop' } }),
    });
    expect(another).toBe('not-carried-over');
    expect(account(backup, mechanic)?.login).toBe('mechanic');

    const unread = backupOfNow();
    expect(finishRestore(unread, restored(NOTHING))).toBe('not-carried-over');
  });

  it("takes away again what was taken away, though the staff's accounts can't be read", async () => {
    const mechanic = await addUser(db, workshopId, { login: 'mechanic', presets: ['mechanic'] });
    const phone = addDevice(db, workshopId, { kind: 'phone' }).id;
    const backup = backupOfNow();
    // Since: the phone was revoked and the mechanic deactivated, then renamed; and a table of the
    // accounts can no longer be read.
    db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(TEST_NOW + 1_000, phone);
    db.prepare("UPDATE users SET status = 'deactivated', login = 'mark.m' WHERE id = ?").run(
      mechanic,
    );
    db.exec('ALTER TABLE permission_set_permissions RENAME TO permission_set_codes');
    const heard: unknown[] = [];

    const outcome = finishRestore(
      backup,
      restored(carryOverOf(db, frontDesk, (error) => heard.push(error))),
    );

    expect(heard).toHaveLength(1);
    expect(outcome).toBe('not-carried-over');
    expect(backup.prepare('SELECT revoked_at FROM devices WHERE id = ?').get(phone)).toEqual({
      revoked_at: TEST_NOW + 1_000,
    });
    expect(account(backup, mechanic)).toMatchObject({ status: 'deactivated', login: 'mechanic' });
  });

  it('finishes as it did before the accounts carried over, should carrying them over fail', async () => {
    const mechanic = await addUser(db, workshopId, { login: 'mechanic', presets: ['mechanic'] });
    const gone = await addUser(db, workshopId, { login: 'gone', presets: ['mechanic'] });
    const phone = addDevice(db, workshopId, { kind: 'phone' }).id;
    const backup = backupOfNow();
    db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(TEST_NOW + 1_000, phone);
    db.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").run(gone);
    db.prepare("UPDATE users SET login = 'mark.m', password_hash = ? WHERE id = ?").run(
      await hashPassword('New password 2027'),
      mechanic,
    );
    // A fault, once the carry-over has changed a login, as a bug or data it never expected may
    // make: every start would fail on it while the restore is to be finished.
    backup.exec(
      "CREATE TEMP TRIGGER carry_over_fails BEFORE UPDATE OF password_hash ON users BEGIN SELECT RAISE(ABORT, 'a fault in the carry-over'); END",
    );
    const heard: unknown[] = [];

    const outcome = finishRestore(backup, {
      ...restored(carryOverOf(db, frontDesk, unexpected)),
      carryOverFailed: (error) => heard.push(error),
    });

    expect(outcome).toBe('not-carried-over');
    expect(heard).toEqual([expect.objectContaining({ message: 'a fault in the carry-over' })]);
    // Nothing of it stays, but the device revoked and the user deactivated since.
    expect(account(backup, mechanic)).toMatchObject({ login: 'mechanic', version: 1 });
    expect(account(backup, gone)).toMatchObject({ status: 'deactivated', version: 2 });
    expect(backup.prepare('SELECT revoked_at FROM devices WHERE id = ?').get(phone)).toEqual({
      revoked_at: TEST_NOW + 1_000,
    });
    expect(entriesOf(backup)).toEqual([
      expect.objectContaining({ action: 'device.revoked', actorId: owner, entityId: phone }),
      {
        action: 'user.deactivated',
        actorId: owner,
        deviceId: frontDesk,
        entityId: gone,
        changes: { status: ['active', 'deactivated'] },
      },
      expect.objectContaining({
        action: 'backup.restored',
        changes: { carryOver: [null, 'not-carried-over'] },
      }),
    ]);
  });

  it('refuses a backup with no active owner of its own, whom nothing can keep (decision 5)', () => {
    db.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").run(owner);
    const backup = backupOfNow();

    expect(leavesAnOwner(backup, carryOverOf(db, frontDesk, unexpected), null)).toBe(false);
  });

  it('reads a finish a version recorded before the accounts carried over as carrying none over', () => {
    const backup = backupOfNow();
    // As such a version marked it: with no outcome.
    transaction(backup, () =>
      recordAudit(backup, {
        workshopId,
        at: RESTORED_AT,
        actorId: owner,
        action: 'backup.restored',
        entityType: 'backup',
        entityId: 'motoservice-2026-12-30T00-00-00.000Z.tar.gz',
      }),
    );

    expect(finishRestore(backup, { ...restored(NOTHING), carryOver: readsNothing })).toBe(
      'not-carried-over',
    );
  });

  it('does the same going back by hand (AC 18)', async () => {
    const mechanic = await addUser(db, workshopId, { login: 'mechanic', presets: ['mechanic'] });
    const copy = backupOfNow();
    const changed = await hashPassword('New password 2027');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(changed, mechanic);
    const wentBack = {
      replaced: 'backups/database/20261230T120200000Z-1.4.0-restore-a1b2c3.db',
      at: TEST_NOW + 120_000,
      carryOver: () => carryOverOfGoingBack(db, unexpected),
      carryOverFailed: unexpected,
    };

    expect(finishGoingBack(copy, wentBack)).toBe('carried-over');
    expect(account(copy, mechanic)?.password_hash).toBe(changed);
    expect(entriesOf(copy)[0]).toMatchObject({
      action: 'user.password_carried_over',
      actorId: null,
    });
    // Once finished, a second run reads nothing.
    expect(finishGoingBack(copy, wentBack)).toBeUndefined();
  });
});
