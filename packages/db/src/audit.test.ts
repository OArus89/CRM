import { describe, expect, it } from 'vitest';
import { recordAudit, type AuditEntry } from './audit.ts';
import { migratedDatabase } from './test-support.ts';
import { transaction } from './transaction.ts';

const entry = (workshopId: string): AuditEntry => ({
  workshopId,
  at: 1_798_632_000_000,
  actorId: 'user-1',
  deviceId: 'device-1',
  action: 'work_order.status_changed',
  entityType: 'work_order',
  entityId: 'wo-1',
  changes: { status: ['accepted', 'diagnostics'] },
});

describe('recordAudit', () => {
  it('records the change in the transaction that makes it', () => {
    const { db, workshopId } = migratedDatabase();

    const id = transaction(db, () => recordAudit(db, entry(workshopId)));

    expect(db.prepare('SELECT * FROM audit_log').all()).toEqual([
      {
        id,
        workshop_id: workshopId,
        at: 1_798_632_000_000,
        actor_id: 'user-1',
        device_id: 'device-1',
        action: 'work_order.status_changed',
        entity_type: 'work_order',
        entity_id: 'wo-1',
        changes: '{"status":["accepted","diagnostics"]}',
      },
    ]);
  });

  it('refuses to record a change outside a transaction', () => {
    const { db, workshopId } = migratedDatabase();

    expect(() => recordAudit(db, entry(workshopId))).toThrow(
      'An audit entry is written in the transaction of the change it records',
    );
  });

  it('rolls back with the change it records', () => {
    const { db, workshopId } = migratedDatabase();

    expect(() =>
      transaction(db, () => {
        recordAudit(db, entry(workshopId));
        throw new Error('The change failed');
      }),
    ).toThrow('The change failed');
    expect(db.prepare('SELECT count(*) AS count FROM audit_log').get()).toEqual({ count: 0 });
  });
});
