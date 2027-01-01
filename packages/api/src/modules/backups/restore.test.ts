import { closeDatabase, type Sqlite } from '@motoservice/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addDevice,
  addUser,
  addWorkshop,
  migratedDatabase,
  openSession,
  TEST_NOW,
} from '../../testing.ts';
import { carryOverOf, finishGoingBack, finishRestore, type RestoredData } from './restore.ts';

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

/** A restore asked for from the front desk, carrying over CARRY_OVER. */
function restored(carryOver: RestoredData['carryOver']): RestoredData {
  return {
    backup: 'motoservice-2026-12-30T00-00-00.000Z.tar.gz',
    restoredAt: RESTORED_AT,
    requestedBy: { userId: owner, deviceId: frontDesk },
    carryOver,
  };
}

const NOTHING = { revokedDevices: [], deactivatedUsers: [], requestingDevice: null };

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

    expect(carryOverOf(db, frontDesk)).toEqual({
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
    });
    expect(carryOverOf(db, revoked).requestingDevice).toBeNull();
    expect(carryOverOf(db, null).requestingDevice).toBeNull();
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
          // The front desk, which the copy knows too, and the office PC, paired since.
          pairedDevices: [{ ...OFFICE, id: frontDesk, credentialHash: 'hash-front-desk' }, OFFICE],
        };
      },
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
        changes: null,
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
        changes: null,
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
