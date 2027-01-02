import { RESTORE_CARRY_OVERS } from '@motoservice/contracts';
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
  type Accounts,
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
 * REQUESTING_DEVICE_ID that asked for the restore, unless it has been revoked since. The accounts
 * are read apart: should they fail to read, as a damaged table, or one a newer version changed,
 * may, UNREADABLE hears why, and none carry over, while the devices revoked and the users
 * deactivated still do.
 */
export function carryOverOf(
  db: Sqlite,
  requestingDeviceId: string | null,
  unreadable: (error: unknown) => void,
): CarryOver {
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
    accounts: accountsOrNull(db, unreadable),
  };
}

/** The accounts of DB (accountsOf), or null when they can't be read: UNREADABLE hears why. */
function accountsOrNull(db: Sqlite, unreadable: (error: unknown) => void): Accounts | null {
  try {
    return accountsOf(db);
  } catch (error) {
    unreadable(error);
    return null;
  }
}

/**
 * What this database, which going back by hand replaced, knows that the copy put back must keep
 * (GoingBackCarryOver). Should the staff's accounts fail to read, UNREADABLE hears why
 * (carryOverOf).
 */
export function carryOverOfGoingBack(
  db: Sqlite,
  unreadable: (error: unknown) => void,
): GoingBackCarryOver {
  const { revokedDevices, deactivatedUsers, accounts } = carryOverOf(db, null, unreadable);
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
 * (docs/modules/users.md, decision 5), with no need to keep the restored data's own owners. A
 * restore that would leave none is refused as it is asked for. One that holds no workshop leaves
 * nothing to sign in to either way.
 */
export function leavesAnOwner(
  restored: Sqlite,
  carryOver: CarryOver,
  requesterId: string | null,
): boolean {
  const accounts = accountsOf(restored);
  return accounts === null || planCarryOver(accounts, carryOver, requesterId).ownerRemains;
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
  /** Reads what the database the restore replaced passes on, while the restore is unfinished. */
  readonly carryOver: () => CarryOver;
  /** Hears why the staff's accounts didn't carry over after all (carryOverAccounts). */
  readonly carryOverFailed: (error: unknown) => void;
}

/**
 * Finishes a restore in the restored database, once it is open and migrated and before the server
 * serves anything (architecture §15): as resetAccess does, and the device that asked stays paired
 * (CarryOver), and the user who asked keeps their access. The restore goes into the audit log,
 * which also tells a second run that it is done: running it again changes nothing, and reads
 * nothing of the database replaced. Returns what became of the staff's accounts, for the
 * latest-restore notice, as the first run recorded it.
 */
export function finishRestore(db: Sqlite, restore: RestoredData): CarryOverOutcome {
  const now = restore.restoredAt;
  const marker = { action: 'backup.restored', entityType: 'backup', entityId: restore.backup };
  // Once it is finished, the database it replaced needs no reading, which goes before the
  // transaction, as all file IO does: the entry that marks the finish says what became of the
  // accounts. An earlier start may have stopped before it folded the finish in (resetAccess).
  const recorded = outcomeRecorded(db, marker, now);
  if (recorded !== undefined) {
    foldInWal(db);
    return recorded;
  }
  const carryOver = restore.carryOver();
  // The owner a new server made, who asked in place of the setup or in safe mode, is no user of the
  // restored data; the PC they asked from is its device.
  const actor = {
    actorId: restore.requestedBy?.userId,
    deviceId: restore.requestedBy?.deviceId ?? carryOver.requestingDevice?.id,
  };
  const reset = {
    at: now,
    carryOver,
    requesterId: restore.requestedBy?.userId ?? null,
    actor,
    marker,
    carryOverFailed: restore.carryOverFailed,
  };
  return resetAccess(db, reset, (workshopId) => {
    const requesting = carryOver.requestingDevice;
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
  /** Hears why the staff's accounts didn't carry over after all (carryOverAccounts). */
  readonly carryOverFailed: (error: unknown) => void;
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
  if (outcomeRecorded(db, marker, now) !== undefined) {
    foldInWal(db);
    return undefined;
  }
  const carryOver = wentBack.carryOver();
  // No device and no user asked for it.
  const reset = {
    at: now,
    carryOver,
    requesterId: null,
    actor: {},
    marker,
    carryOverFailed: wentBack.carryOverFailed,
  };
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
  /** The audit entry that records it, written last, with what became of the staff's accounts. */
  readonly marker: Pick<AuditEntry, 'action' | 'entityType' | 'entityId'>;
  /** Hears why the staff's accounts didn't carry over after all (carryOverAccounts). */
  readonly carryOverFailed: (error: unknown) => void;
}

/**
 * What a database put in place of another does before the server serves anything, as a restore and
 * going back by hand both put one there. Every session ends and every pairing code expires, so that
 * everyone signs in again: its sessions and codes belong to a time since gone. The devices revoked
 * and users deactivated in the database it replaced lose their access again, and the staff's
 * passwords, logins and sets carry over (carryOverAccounts). MORE does what the one case needs
 * besides, in the same transaction. The audit entry MARKER records what became of the accounts,
 * and tells a second run that it is done, which answers that. A database from before the setup
 * holds no workshop, and nothing to sign in to.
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
    const recorded = outcomeRecorded(db, reset.marker, now);
    if (recorded !== undefined) return recorded;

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

    const outcome = carryOverAccounts(db, reset, workshop.id);

    more(workshop.id);

    recordAudit(db, {
      workshopId: workshop.id,
      at: now,
      ...actor,
      ...reset.marker,
      changes: { carryOver: [null, outcome] },
    });
    return outcome;
  });
  // NORMAL sync leaves the commit to the next checkpoint, so a power loss could take it back after
  // the server reported ready, and no start would run this again: what it takes away would come
  // back. So every run folds the WAL in, also one after a start that stopped between the commit
  // and the fold. Nothing else has the database open yet, so the WAL folds in whole.
  foldInWal(db);
  return outcome;
}

/**
 * Carries the staff's accounts over into DB, the database put in place (planCarryOver), in a
 * savepoint of the finish's transaction, and says what came of it. Should that fail, what it did is
 * undone, and the finish goes on as it did before the accounts carried over: the users deactivated
 * in the database replaced are deactivated, and nothing else of the accounts changes. RESET hears
 * why. So a fault in it can't fail every start while the finish is pending.
 */
function carryOverAccounts(db: Sqlite, reset: AccessReset, workshopId: string): CarryOverOutcome {
  try {
    // Inside the finish's transaction, a transaction is a savepoint.
    return transaction(db, (): CarryOverOutcome => {
      const restored = accountsOf(db);
      if (restored === null) return 'not-carried-over';
      const plan = planCarryOver(restored, reset.carryOver, reset.requesterId);
      applyCarryOver(db, plan, { workshopId, at: reset.at, actor: reset.actor });
      return plan.outcome;
    });
  } catch (error) {
    // One that took the whole transaction with it leaves nothing to go on with.
    if (!db.inTransaction) throw error;
    reset.carryOverFailed(error);
    deactivateAsBefore(db, reset);
    return 'not-carried-over';
  }
}

/**
 * Deactivates in DB the users the database RESET replaced had deactivated, whichever their
 * workshop, as the finish did before the staff's accounts carried over (carryOverAccounts).
 */
function deactivateAsBefore(db: Sqlite, reset: AccessReset): void {
  const orm = ormOf(db);
  const deactivated = reset.carryOver.deactivatedUsers;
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
      .set({ status: 'deactivated', version: sql`${users.version} + 1`, updatedAt: reset.at })
      .where(eq(users.id, user.id))
      .run();
    recordAudit(db, {
      workshopId: user.workshopId,
      at: reset.at,
      ...reset.actor,
      action: 'user.deactivated',
      entityType: 'user',
      entityId: user.id,
      changes: { status: ['active', 'deactivated'] },
    });
  }
}

/**
 * What the run that wrote MARKER AT, the audit entry resetAccess writes last, did of the staff's
 * accounts, as the entry records it; undefined when no run finished. One a version wrote before the
 * accounts carried over records nothing, as it carried nothing over.
 */
function outcomeRecorded(
  db: Sqlite,
  marker: AccessReset['marker'],
  at: number,
): CarryOverOutcome | undefined {
  const entry = ormOf(db)
    .select({ changes: auditLog.changes })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.action, marker.action),
        eq(auditLog.entityId, marker.entityId),
        eq(auditLog.at, at),
      ),
    )
    .get();
  if (entry === undefined) return undefined;
  const changes: unknown = entry.changes === null ? null : JSON.parse(entry.changes);
  const recorded =
    typeof changes === 'object' && changes !== null && 'carryOver' in changes
      ? changes.carryOver
      : undefined;
  const outcome = Array.isArray(recorded) ? (recorded as unknown[])[1] : undefined;
  return RESTORE_CARRY_OVERS.find((each) => each === outcome) ?? 'not-carried-over';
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
