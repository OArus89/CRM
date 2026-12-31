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
import { carryOverOf, finishRestore, type RestoredData } from './restore.ts';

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

const NOTHING = { revokedDevices: [], deactivatedUsers: [] };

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
  it('lists the devices revoked and the users deactivated', async () => {
    const revoked = addDevice(db, workshopId).id;
    db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(TEST_NOW - 1, revoked);
    const gone = await addUser(db, workshopId, { login: 'gone', status: 'deactivated' });

    expect(carryOverOf(db)).toEqual({
      revokedDevices: [{ id: revoked, revokedAt: TEST_NOW - 1 }],
      deactivatedUsers: [gone],
    });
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
