import type { Device } from '@motoservice/contracts';
import { newId, ormOf, recordAudit, schema, transaction, type Sqlite } from '@motoservice/db';
import { canonicalCode, PAIRING_CODE_GROUPS } from '@motoservice/domain';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { permissionsOf, type Caller } from '../../platform/auth/caller.ts';
import { newCode } from '../../platform/auth/codes.ts';
import { hashToken, newToken } from '../../platform/auth/secrets.ts';

const { devices, pairingCodes, sessions, users } = schema;

/** How long a pairing code works (architecture §7.3). */
export const PAIRING_CODE_LIFETIME_MS = 10 * 60 * 1000;

export type DeviceKind = 'pc' | 'phone';

type DeviceRow = typeof devices.$inferSelect;

/** A device as a client sees it; CURRENT_ID is the device that asks. */
function deviceOf(row: DeviceRow, currentId: string | undefined): Device {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    pairedAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    revokedAt: row.revokedAt,
    version: row.version,
    current: row.id === currentId,
  };
}

/** The hash a code is kept as: the SHA-256 of its characters without the hyphen. */
function hashCode(canonical: string): string {
  return hashToken(canonical);
}

/**
 * A new one-time code that pairs a device of KIND, for CALLER to show on their screen. It replaces
 * the caller's unused code for the same kind, so that only the latest one shown works.
 */
export function issuePairingCode(
  db: Sqlite,
  caller: Caller,
  kind: DeviceKind,
  now: number,
): { readonly code: string; readonly expiresAt: number } {
  const code = newCode(PAIRING_CODE_GROUPS);
  const canonical = canonicalCode(code, PAIRING_CODE_GROUPS);
  if (canonical === undefined) throw new Error('A new pairing code does not read back');
  const expiresAt = now + PAIRING_CODE_LIFETIME_MS;
  transaction(db, () => {
    const orm = ormOf(db);
    orm
      .update(pairingCodes)
      .set({ expiresAt: now })
      .where(
        and(
          eq(pairingCodes.workshopId, caller.workshopId),
          eq(pairingCodes.createdBy, caller.user.id),
          eq(pairingCodes.kind, kind),
          isNull(pairingCodes.usedAt),
          gt(pairingCodes.expiresAt, now),
        ),
      )
      .run();
    const id = newId(now);
    orm
      .insert(pairingCodes)
      .values({
        id,
        workshopId: caller.workshopId,
        kind,
        codeHash: hashCode(canonical),
        createdBy: caller.user.id,
        issuingDeviceId: caller.device.id,
        createdAt: now,
        expiresAt,
      })
      .run();
    recordAudit(db, {
      workshopId: caller.workshopId,
      at: now,
      actorId: caller.user.id,
      deviceId: caller.device.id,
      action: 'device.pairing_code_issued',
      entityType: 'pairing_code',
      entityId: id,
      changes: { kind: [null, kind] },
    });
  });
  return { code, expiresAt };
}

export type Pairing =
  | { readonly kind: 'paired'; readonly device: Device; readonly credential: string }
  | { readonly kind: 'wrong-kind'; readonly codeKind: string }
  | { readonly kind: 'refused' };

/**
 * Pairs a new device of KIND named NAME with a code TYPED as its user typed it, or as its QR code
 * carried it. A code works once, until it expires, and only while the user who asked for it is
 * active and may still pair devices: any other code is refused alike. A code for another kind of
 * device is kept for the right one.
 */
export function pairDevice(
  db: Sqlite,
  typed: string,
  device: { readonly kind: DeviceKind; readonly name: string },
  now: number,
): Pairing {
  const canonical = canonicalCode(typed, PAIRING_CODE_GROUPS);
  if (canonical === undefined) return { kind: 'refused' };
  const credential = newToken();
  return transaction(db, (): Pairing => {
    const orm = ormOf(db);
    const code = orm
      .select()
      .from(pairingCodes)
      .where(
        and(
          eq(pairingCodes.codeHash, hashCode(canonical)),
          isNull(pairingCodes.usedAt),
          gt(pairingCodes.expiresAt, now),
        ),
      )
      .get();
    if (code === undefined || !mayPair(db, code.workshopId, code.createdBy)) {
      return { kind: 'refused' };
    }
    if (code.kind !== device.kind) return { kind: 'wrong-kind', codeKind: code.kind };
    const row: DeviceRow = {
      id: newId(now),
      workshopId: code.workshopId,
      kind: code.kind,
      name: device.name,
      credentialHash: hashToken(credential),
      lastSeenAt: null,
      revokedAt: null,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    orm.insert(devices).values(row).run();
    orm
      .update(pairingCodes)
      .set({ usedAt: now, deviceId: row.id })
      .where(eq(pairingCodes.id, code.id))
      .run();
    // The user who showed the code let the device in.
    recordAudit(db, {
      workshopId: code.workshopId,
      at: now,
      actorId: code.createdBy,
      deviceId: row.id,
      action: 'device.paired',
      entityType: 'device',
      entityId: row.id,
    });
    return { kind: 'paired', device: deviceOf(row, row.id), credential };
  });
}

/** Whether the user USER_ID is active and holds devices.manage, as a code's creator must be. */
function mayPair(db: Sqlite, workshopId: string, userId: string): boolean {
  const user = ormOf(db)
    .select({ status: users.status })
    .from(users)
    .where(and(eq(users.workshopId, workshopId), eq(users.id, userId)))
    .get();
  return user?.status === 'active' && permissionsOf(db, workshopId, userId).has('devices.manage');
}

/** Every device of CALLER's workshop ever paired, the newest first. */
export function listDevices(db: Sqlite, caller: Caller): Device[] {
  return ormOf(db)
    .select()
    .from(devices)
    .where(eq(devices.workshopId, caller.workshopId))
    .orderBy(desc(devices.createdAt), desc(devices.id))
    .all()
    .map((row) => deviceOf(row, caller.device.id));
}

export type Revocation =
  | { readonly kind: 'revoked'; readonly device: Device }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'own-device' };

/**
 * Revokes a device of CALLER's workshop, as of VERSION, and ends its sessions at once, and the
 * unused pairing codes asked for from it, as from a stolen phone. CALLER's own device is refused,
 * so that nobody locks themselves out with a click. Revoking a device revoked already changes
 * nothing and succeeds, whatever version is sent, so that a retry after a lost answer does no harm.
 */
export function revokeDevice(
  db: Sqlite,
  caller: Caller,
  deviceId: string,
  version: number,
  now: number,
): Revocation {
  if (deviceId === caller.device.id) return { kind: 'own-device' };
  return transaction(db, (): Revocation => {
    const orm = ormOf(db);
    const ofWorkshop = and(eq(devices.workshopId, caller.workshopId), eq(devices.id, deviceId));
    const row = orm.select().from(devices).where(ofWorkshop).get();
    if (row === undefined) return { kind: 'not-found' };
    if (row.revokedAt !== null) return { kind: 'revoked', device: deviceOf(row, caller.device.id) };
    if (row.version !== version) return { kind: 'conflict' };
    orm
      .update(devices)
      .set({ revokedAt: now, version: sql`${devices.version} + 1`, updatedAt: now })
      .where(ofWorkshop)
      .run();
    orm
      .update(sessions)
      .set({ endedAt: now })
      .where(
        and(
          eq(sessions.workshopId, caller.workshopId),
          eq(sessions.deviceId, deviceId),
          isNull(sessions.endedAt),
        ),
      )
      .run();
    orm
      .update(pairingCodes)
      .set({ expiresAt: now })
      .where(
        and(
          eq(pairingCodes.workshopId, caller.workshopId),
          eq(pairingCodes.issuingDeviceId, deviceId),
          isNull(pairingCodes.usedAt),
          gt(pairingCodes.expiresAt, now),
        ),
      )
      .run();
    recordAudit(db, {
      workshopId: caller.workshopId,
      at: now,
      actorId: caller.user.id,
      deviceId: caller.device.id,
      action: 'device.revoked',
      entityType: 'device',
      entityId: deviceId,
    });
    const revoked = { ...row, revokedAt: now, version: row.version + 1, updatedAt: now };
    return { kind: 'revoked', device: deviceOf(revoked, caller.device.id) };
  });
}
