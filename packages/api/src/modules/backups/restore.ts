import { ormOf, recordAudit, schema, transaction, type Sqlite } from '@motoservice/db';
import { and, asc, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { CarryOver } from '../../options.ts';

const { auditLog, devices, pairingCodes, sessions, users, workshops } = schema;

/**
 * What this database, which a restore replaced, knows that the restored one must keep (CarryOver):
 * the devices revoked in it, the users deactivated, and the device REQUESTING_DEVICE_ID that asked
 * for the restore, unless it has been revoked since.
 */
export function carryOverOf(db: Sqlite, requestingDeviceId: string | null): CarryOver {
  const orm = ormOf(db);
  const requesting =
    requestingDeviceId === null
      ? undefined
      : orm
          .select({
            id: devices.id,
            kind: devices.kind,
            name: devices.name,
            credentialHash: devices.credentialHash,
            lastSeenAt: devices.lastSeenAt,
            createdAt: devices.createdAt,
          })
          .from(devices)
          .where(and(eq(devices.id, requestingDeviceId), isNull(devices.revokedAt)))
          .get();
  return {
    requestingDevice:
      requesting === undefined
        ? null
        : { ...requesting, kind: requesting.kind === 'phone' ? 'phone' : 'pc' },
    revokedDevices: orm
      .select({ id: devices.id, revokedAt: devices.revokedAt })
      .from(devices)
      .where(isNotNull(devices.revokedAt))
      .all()
      .flatMap(({ id, revokedAt }) => (revokedAt === null ? [] : [{ id, revokedAt }])),
    deactivatedUsers: orm
      .select({ id: users.id })
      .from(users)
      .where(eq(users.status, 'deactivated'))
      .all()
      .map(({ id }) => id),
  };
}

/** A restore the server carried out as it started, as finishRestore needs it. */
export interface RestoredData {
  /** The backup's file name. */
  readonly backup: string;
  /** When the restored files took their places. */
  readonly restoredAt: number;
  readonly requestedBy: { readonly userId: string; readonly deviceId: string } | null;
  readonly carryOver: CarryOver;
}

/**
 * Finishes a restore in the restored database, once it is open and migrated and before the server
 * serves anything (architecture §15). Every session ends and every pairing code expires, so that
 * everyone signs in again: the backup's sessions and codes belong to a time since gone. The
 * devices revoked and users deactivated in the database the restore replaced lose their access
 * again, and the device that asked stays paired (CarryOver). The restore goes into the audit log,
 * which also tells a second run that it is done: running it again changes nothing.
 */
export function finishRestore(db: Sqlite, restore: RestoredData): void {
  const orm = ormOf(db);
  const now = restore.restoredAt;
  // A PC that asked with the setup code has no user, but is the device that asked.
  const actor = {
    actorId: restore.requestedBy?.userId,
    deviceId: restore.requestedBy?.deviceId ?? restore.carryOver.requestingDevice?.id,
  };
  transaction(db, () => {
    // A backup made before the setup holds no workshop, and nothing to sign in to.
    const workshop = orm
      .select({ id: workshops.id })
      .from(workshops)
      .orderBy(asc(workshops.createdAt))
      .get();
    if (workshop === undefined) return;
    const recorded = orm
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'backup.restored'),
          eq(auditLog.entityId, restore.backup),
          eq(auditLog.at, now),
        ),
      )
      .get();
    if (recorded !== undefined) return;

    orm.update(sessions).set({ endedAt: now }).where(isNull(sessions.endedAt)).run();
    orm
      .update(pairingCodes)
      .set({ expiresAt: now })
      .where(and(isNull(pairingCodes.usedAt), gt(pairingCodes.expiresAt, now)))
      .run();

    const revoked = new Map(restore.carryOver.revokedDevices.map((d) => [d.id, d.revokedAt]));
    const stillPaired =
      revoked.size === 0
        ? []
        : orm
            .select({ id: devices.id, workshopId: devices.workshopId })
            .from(devices)
            .where(and(inArray(devices.id, [...revoked.keys()]), isNull(devices.revokedAt)))
            .all();
    for (const device of stillPaired) {
      orm
        .update(devices)
        .set({
          revokedAt: revoked.get(device.id) ?? now,
          version: sql`${devices.version} + 1`,
          updatedAt: now,
        })
        .where(eq(devices.id, device.id))
        .run();
      recordAudit(db, {
        workshopId: device.workshopId,
        at: now,
        ...actor,
        action: 'device.revoked',
        entityType: 'device',
        entityId: device.id,
      });
    }

    const deactivated = restore.carryOver.deactivatedUsers;
    const stillActive =
      deactivated.length === 0
        ? []
        : orm
            .select({ id: users.id, workshopId: users.workshopId })
            .from(users)
            .where(and(inArray(users.id, [...deactivated]), eq(users.status, 'active')))
            .all();
    for (const user of stillActive) {
      orm
        .update(users)
        .set({ status: 'deactivated', version: sql`${users.version} + 1`, updatedAt: now })
        .where(eq(users.id, user.id))
        .run();
      recordAudit(db, {
        workshopId: user.workshopId,
        at: now,
        ...actor,
        action: 'user.deactivated',
        entityType: 'user',
        entityId: user.id,
        changes: { status: ['active', 'deactivated'] },
      });
    }

    // Unknown to the backup, as one paired since it was made: paired again, as it was.
    const requesting = restore.carryOver.requestingDevice;
    const known =
      requesting !== null &&
      orm
        .select({ id: devices.id })
        .from(devices)
        .where(
          or(eq(devices.id, requesting.id), eq(devices.credentialHash, requesting.credentialHash)),
        )
        .get() !== undefined;
    if (requesting !== null && !known) {
      orm
        .insert(devices)
        .values({
          id: requesting.id,
          workshopId: workshop.id,
          kind: requesting.kind,
          name: requesting.name,
          credentialHash: requesting.credentialHash,
          lastSeenAt: requesting.lastSeenAt,
          createdAt: requesting.createdAt,
          updatedAt: now,
        })
        .run();
      recordAudit(db, {
        workshopId: workshop.id,
        at: now,
        ...actor,
        // One that asked with the setup code is new to the workshop: the restore pairs it.
        action: restore.requestedBy === null ? 'device.paired' : 'device.carried_over',
        entityType: 'device',
        entityId: requesting.id,
      });
    }

    recordAudit(db, {
      workshopId: workshop.id,
      at: now,
      ...actor,
      action: 'backup.restored',
      entityType: 'backup',
      entityId: restore.backup,
    });
  });
}
