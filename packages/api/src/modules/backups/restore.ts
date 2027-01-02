import {
  foldInWal,
  ormOf,
  recordAudit,
  schema,
  transaction,
  type AuditEntry,
  type Sqlite,
} from '@motoservice/db';
import { and, asc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { CarryOver, PairedDevice } from '../../options.ts';
import {
  accountsOf,
  applyCarryOver,
  planCarryOver,
  type CarryOverOutcome,
} from '../users/carry-over.ts';

const { auditLog, devices, pairingCodes, sessions, users, workshops } = schema;

/** What a database put in place of another takes of a device to keep it paired (PairedDevice). */
const PAIRED_DEVICE = {
  id: devices.id,
  kind: devices.kind,
  name: devices.name,
  credentialHash: devices.credentialHash,
  lastSeenAt: devices.lastSeenAt,
  createdAt: devices.createdAt,
};

/**
 * What this database, which a restore replaced, knows that the restored one must keep (CarryOver):
 * the devices revoked in it, the users deactivated, the staff's accounts, and the device
 * REQUESTING_DEVICE_ID that asked for the restore, unless it has been revoked since.
 */
export function carryOverOf(db: Sqlite, requestingDeviceId: string | null): CarryOver {
  const orm = ormOf(db);
  const requesting =
    requestingDeviceId === null
      ? undefined
      : orm
          .select(PAIRED_DEVICE)
          .from(devices)
          .where(and(eq(devices.id, requestingDeviceId), isNull(devices.revokedAt)))
          .get();
  return {
    requestingDevice: requesting === undefined ? null : asPaired(requesting),
    revokedDevices: orm
      .select({ id: devices.id, revokedAt: devices.revokedAt })
      .from(devices)
      .where(isNotNull(devices.revokedAt))
      .all()
      .flatMap(({ id, revokedAt }) => (revokedAt === null ? [] : [{ id, revokedAt }])),
    // Any status but active takes access away, one a newer version added too: going back reads a
    // newer version's database.
    deactivatedUsers: orm
      .select({ id: users.id })
      .from(users)
      .where(ne(users.status, 'active'))
      .all()
      .map(({ id }) => id),
    accounts: accountsOf(db),
  };
}

/**
 * What this database, which going back by hand replaced, knows that the copy put back must keep
 * (GoingBackCarryOver).
 */
export function carryOverOfGoingBack(db: Sqlite): GoingBackCarryOver {
  const { revokedDevices, deactivatedUsers, accounts } = carryOverOf(db, null);
  const pairedDevices = ormOf(db)
    .select(PAIRED_DEVICE)
    .from(devices)
    .where(isNull(devices.revokedAt))
    .all()
    .map(asPaired);
  return { revokedDevices, deactivatedUsers, accounts, pairedDevices };
}

/**
 * Whether putting the database RESTORED, such as a backup's before its migrations run, in place of
 * the one whose CARRY_OVER it is would leave the workshop an active user with the owner preset,
 * once what changed since carries over and the user REQUESTER_ID who asks keeps their access
 * (docs/modules/users.md, decision 5). A restore that would leave none is refused as it is asked
 * for. One that holds no workshop leaves nothing to sign in to either way.
 */
export function leavesAnOwner(
  restored: Sqlite,
  carryOver: CarryOver,
  requesterId: string | null,
): boolean {
  const accounts = accountsOf(restored);
  return (
    accounts === null || planCarryOver(accounts, carryOver, requesterId).outcome !== 'owners-kept'
  );
}

function asPaired(device: Omit<PairedDevice, 'kind'> & { readonly kind: string }): PairedDevice {
  return { ...device, kind: device.kind === 'phone' ? 'phone' : 'pc' };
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
 * serves anything (architecture §15): as resetAccess does, and the device that asked stays paired
 * (CarryOver), and the user who asked keeps their access. The restore goes into the audit log,
 * which also tells a second run that it is done: running it again changes nothing. Returns what
 * became of the staff's accounts, for the latest-restore notice.
 */
export function finishRestore(db: Sqlite, restore: RestoredData): CarryOverOutcome {
  const now = restore.restoredAt;
  // The owner a new server made, who asked in place of the setup or in safe mode, is no user of the
  // restored data; the PC they asked from is its device.
  const actor = {
    actorId: restore.requestedBy?.userId,
    deviceId: restore.requestedBy?.deviceId ?? restore.carryOver.requestingDevice?.id,
  };
  const marker = { action: 'backup.restored', entityType: 'backup', entityId: restore.backup };
  const reset = {
    at: now,
    carryOver: restore.carryOver,
    requesterId: restore.requestedBy?.userId ?? null,
    actor,
    marker,
  };
  return resetAccess(db, reset, (workshopId) => {
    const requesting = restore.carryOver.requestingDevice;
    if (requesting === null) return;
    keepPaired(db, {
      workshopId,
      at: now,
      actor,
      device: requesting,
      // One that asked in place of the setup or in safe mode is new to the workshop: the restore
      // pairs it.
      action: restore.requestedBy === null ? 'device.paired' : 'device.carried_over',
    });
  });
}

/**
 * What the database that going back by hand replaced knows and the copy put back may not: what a
 * restore carries over (CarryOver), and the devices paired in it and not revoked, which had access
 * until it went back. They stay paired: a copy from before they were paired, whose own devices have
 * all been revoked since, would otherwise leave no device to sign in on.
 */
export interface GoingBackCarryOver extends Pick<
  CarryOver,
  'revokedDevices' | 'deactivatedUsers' | 'accounts'
> {
  readonly pairedDevices: readonly PairedDevice[];
}

/** Going back by hand (ADR 0002), as finishGoingBack needs it. */
export interface WentBack {
  /** The copy of the database it replaced, as database-changes.json names it. */
  readonly replaced: string;
  /** When it went back. */
  readonly at: number;
  /** Reads what the database it replaced passes on, while going back is unfinished. */
  readonly carryOver: () => GoingBackCarryOver;
}

/**
 * Finishes going back by hand (ADR 0002) in the database put back, once it is open and migrated and
 * before the server serves anything, as resetAccess does: the copy put back belongs to a time since
 * gone. It goes into the audit log as `database.went_back`, which also tells a second run that it
 * is done: running it again changes nothing. Going back can't be refused, so it keeps the copy's
 * owners should no other be left (decision 5); it returns what became of the staff's accounts, and
 * undefined once it had finished.
 */
export function finishGoingBack(db: Sqlite, wentBack: WentBack): CarryOverOutcome | undefined {
  const now = wentBack.at;
  const marker = {
    action: 'database.went_back',
    entityType: 'database',
    entityId: wentBack.replaced,
  };
  // Once it is finished, the database it replaced needs no reading, which goes before the
  // transaction, as all file IO does. An earlier start may have stopped before it folded the
  // finish in (resetAccess).
  if (finished(db, marker, now)) {
    foldInWal(db);
    return undefined;
  }
  const carryOver = wentBack.carryOver();
  // No device and no user asked for it.
  const reset = { at: now, carryOver, requesterId: null, actor: {}, marker };
  return resetAccess(db, reset, (workshopId) => {
    for (const device of carryOver.pairedDevices) {
      keepPaired(db, { workshopId, at: now, actor: {}, device, action: 'device.carried_over' });
    }
  });
}

/** How a database put in place of another takes over from it, for resetAccess. */
interface AccessReset {
  /** When it took the other's place: the time of what it changes. */
  readonly at: number;
  readonly carryOver: Pick<CarryOver, 'revokedDevices' | 'deactivatedUsers' | 'accounts'>;
  /** The user who asked for it, who keeps their access; null when no user of the workshop did. */
  readonly requesterId: string | null;
  /** Who asked for it, as the audit log records each change. */
  readonly actor: Pick<AuditEntry, 'actorId' | 'deviceId'>;
  /** The audit entry that records it, written last. */
  readonly marker: Pick<AuditEntry, 'action' | 'entityType' | 'entityId'>;
}

/**
 * What a database put in place of another does before the server serves anything, as a restore and
 * going back by hand both put one there. Every session ends and every pairing code expires, so that
 * everyone signs in again: its sessions and codes belong to a time since gone. The devices revoked
 * and users deactivated in the database it replaced lose their access again, and the staff's
 * passwords, logins and sets carry over (planCarryOver). MORE does what the one case needs besides,
 * in the same transaction. The audit entry MARKER tells a second run that it is done, which
 * answers what the first did of the accounts. A database from before the setup holds no workshop,
 * and nothing to sign in to.
 */
function resetAccess(
  db: Sqlite,
  reset: AccessReset,
  more: (workshopId: string) => void = () => undefined,
): CarryOverOutcome {
  const orm = ormOf(db);
  const now = reset.at;
  const actor = reset.actor;
  const outcome = transaction(db, (): CarryOverOutcome => {
    // A database from before the setup holds no workshop, and nothing to sign in to.
    const workshop = orm
      .select({ id: workshops.id })
      .from(workshops)
      .orderBy(asc(workshops.createdAt))
      .get();
    if (workshop === undefined) return 'not-carried-over';
    if (finished(db, reset.marker, now)) return outcomeRecorded(db, reset, workshop.id);

    orm.update(sessions).set({ endedAt: now }).where(isNull(sessions.endedAt)).run();
    orm
      .update(pairingCodes)
      .set({ expiresAt: now })
      .where(and(isNull(pairingCodes.usedAt), gt(pairingCodes.expiresAt, now)))
      .run();

    const revoked = new Map(reset.carryOver.revokedDevices.map((d) => [d.id, d.revokedAt]));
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

    const restored = accountsOf(db);
    const plan =
      restored === null ? undefined : planCarryOver(restored, reset.carryOver, reset.requesterId);
    if (plan !== undefined) applyCarryOver(db, plan, { workshopId: workshop.id, at: now, actor });

    more(workshop.id);

    recordAudit(db, { workshopId: workshop.id, at: now, ...actor, ...reset.marker });
    return plan?.outcome ?? 'not-carried-over';
  });
  // NORMAL sync leaves the commit to the next checkpoint, so a power loss could take it back after
  // the server reported ready, and no start would run this again: what it takes away would come
  // back. So every run folds the WAL in, also one after a start that stopped between the commit
  // and the fold. Nothing else has the database open yet, so the WAL folds in whole.
  foldInWal(db);
  return outcome;
}

/**
 * What the run of RESET that finished earlier did of the accounts of the workshop WORKSHOP_ID: it
 * kept the owners if the audit log says so, and otherwise carried them over if the database it
 * replaced, which stays as it was, is the workshop's and could be read.
 */
function outcomeRecorded(db: Sqlite, reset: AccessReset, workshopId: string): CarryOverOutcome {
  const kept = ormOf(db)
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.workshopId, workshopId),
        eq(auditLog.action, 'user.owner_kept'),
        eq(auditLog.at, reset.at),
      ),
    )
    .get();
  if (kept !== undefined) return 'owners-kept';
  return reset.carryOver.accounts?.workshopId === workshopId ? 'carried-over' : 'not-carried-over';
}

/** Whether MARKER, the audit entry resetAccess writes last, says that it ran AT. */
function finished(db: Sqlite, marker: AccessReset['marker'], at: number): boolean {
  return (
    ormOf(db)
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, marker.action),
          eq(auditLog.entityId, marker.entityId),
          eq(auditLog.at, at),
        ),
      )
      .get() !== undefined
  );
}

/**
 * Pairs DEVICE again in this database, as it was, unless the database knows it: one paired since
 * the database was made. ACTION goes to the audit log.
 */
function keepPaired(
  db: Sqlite,
  keep: {
    readonly workshopId: string;
    readonly at: number;
    readonly actor: AccessReset['actor'];
    readonly device: PairedDevice;
    readonly action: string;
  },
): void {
  const orm = ormOf(db);
  const { device } = keep;
  const known =
    orm
      .select({ id: devices.id })
      .from(devices)
      .where(or(eq(devices.id, device.id), eq(devices.credentialHash, device.credentialHash)))
      .get() !== undefined;
  if (known) return;
  orm
    .insert(devices)
    .values({
      id: device.id,
      workshopId: keep.workshopId,
      kind: device.kind,
      name: device.name,
      credentialHash: device.credentialHash,
      lastSeenAt: device.lastSeenAt,
      createdAt: device.createdAt,
      updatedAt: keep.at,
    })
    .run();
  recordAudit(db, {
    workshopId: keep.workshopId,
    at: keep.at,
    ...keep.actor,
    action: keep.action,
    entityType: 'device',
    entityId: device.id,
  });
}
