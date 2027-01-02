import { newId, ormOf, recordAudit, schema, transaction, type Sqlite } from '@motoservice/db';
import { and, eq, isNull } from 'drizzle-orm';
import type { Session } from '@motoservice/contracts';
import {
  isPermissionCode,
  isPreset,
  normalizeLogin,
  presetPermissions,
  withImpliedPermissions,
  type PermissionCode,
} from '@motoservice/domain';
import type { Credentials } from './credentials.ts';
import { hashPassword, hashToken, newToken, verifyPassword } from './secrets.ts';

const {
  devices,
  permissionSetPermissions,
  permissionSets,
  sessions,
  userPermissionSets,
  users,
  workshops,
} = schema;

const HOUR_MS = 60 * 60 * 1000;

/** How long sessions last (architecture §10). Settings, which a workshop may tune. */
export interface AuthSettings {
  /** A session ends after this long unused. */
  readonly sessionIdleMs: number;
  /** And this long after it began at the latest, used or not. */
  readonly sessionMaxMs: number;
}

/** A working day unused, and a month at most. */
export const DEFAULT_AUTH_SETTINGS: AuthSettings = {
  sessionIdleMs: 12 * HOUR_MS,
  sessionMaxMs: 30 * 24 * HOUR_MS,
};

/** How often a session's and a device's last use is written: often enough for the idle limit. */
const LAST_SEEN_STEP_MS = 60 * 1000;

export type Device = typeof devices.$inferSelect;

/** Who is calling a protected route: a user signed in on a paired device. */
export interface Caller {
  readonly workshopId: string;
  readonly device: { readonly id: string; readonly kind: string };
  readonly session: { readonly id: string; readonly expiresAt: number };
  readonly user: { readonly id: string; readonly login: string; readonly displayName: string };
  readonly permissions: ReadonlySet<PermissionCode>;
  /**
   * Whether the user must choose a new password before anything else (users.must_change_password):
   * the owner a new server makes, until they finish the setup, and a user with the temporary
   * password the owner gave them, as they added them or reset it, until they change it. The route
   * guard then lets them reach only what choosing one needs (servedBeforePasswordChange), such as
   * finishing the setup, restoring a backup in its place, or changing one's own password.
   */
  readonly mustChangePassword: boolean;
}

/**
 * What a client learns about its caller: who is signed in, in which workshop, what they may do,
 * and until when.
 */
export function sessionOf(db: Sqlite, caller: Caller): Session {
  const workshop = ormOf(db)
    .select({
      name: workshops.name,
      timezone: workshops.timezone,
      currency: workshops.currency,
      printDetails: workshops.printDetails,
    })
    .from(workshops)
    .where(eq(workshops.id, caller.workshopId))
    .get();
  if (workshop === undefined) throw new Error("The caller's workshop does not exist");
  return {
    user: caller.user,
    workshop,
    permissions: [...caller.permissions].sort(),
    expiresAt: caller.session.expiresAt,
    passwordChangeRequired: caller.mustChangePassword,
  };
}

export type Authentication =
  | { readonly kind: 'unpaired' }
  | { readonly kind: 'signed-out'; readonly device: Device }
  | { readonly kind: 'signed-in'; readonly caller: Caller };

/** The paired, unrevoked device a credential belongs to, if any. */
export function pairedDevice(db: Sqlite, credential: string | undefined): Device | undefined {
  if (credential === undefined) return undefined;
  const device = ormOf(db)
    .select()
    .from(devices)
    .where(eq(devices.credentialHash, hashToken(credential)))
    .get();
  return device?.revokedAt === null ? device : undefined;
}

/**
 * Who CREDENTIALS belong to: a paired device and, on it, a live session of an active user. A
 * session ends on its device's revocation, its user's deactivation, sign-out, a time unused or its
 * absolute limit, whichever comes first.
 */
export function authenticate(
  db: Sqlite,
  credentials: Credentials,
  now: number,
  settings: AuthSettings,
): Authentication {
  const device = pairedDevice(db, credentials.device);
  if (device === undefined) return { kind: 'unpaired' };
  const orm = ormOf(db);
  const session =
    credentials.session === undefined
      ? undefined
      : orm
          .select()
          .from(sessions)
          .where(eq(sessions.tokenHash, hashToken(credentials.session)))
          .get();
  const live =
    session !== undefined &&
    session.deviceId === device.id &&
    session.workshopId === device.workshopId &&
    session.endedAt === null &&
    now < session.expiresAt &&
    now < session.lastSeenAt + settings.sessionIdleMs;
  const user = live
    ? orm
        .select()
        .from(users)
        .where(and(eq(users.workshopId, session.workshopId), eq(users.id, session.userId)))
        .get()
    : undefined;
  if (!live || user?.status !== 'active') return { kind: 'signed-out', device };

  transaction(db, () => {
    if (now - session.lastSeenAt >= LAST_SEEN_STEP_MS) {
      orm.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, session.id)).run();
    }
    if (device.lastSeenAt === null || now - device.lastSeenAt >= LAST_SEEN_STEP_MS) {
      orm.update(devices).set({ lastSeenAt: now }).where(eq(devices.id, device.id)).run();
    }
  });
  return {
    kind: 'signed-in',
    caller: {
      workshopId: session.workshopId,
      device: { id: device.id, kind: device.kind },
      session: { id: session.id, expiresAt: session.expiresAt },
      user: { id: user.id, login: user.login, displayName: user.displayName },
      permissions: permissionsOf(db, session.workshopId, user.id),
      mustChangePassword: user.mustChangePassword,
    },
  };
}

/**
 * Every permission a user holds through their sets, presets' from the code and others' from rows,
 * with the codes those imply, such as work_orders.read for work_orders.read_all
 * (docs/modules/work-orders.md, Permissions).
 */
export function permissionsOf(
  db: Sqlite,
  workshopId: string,
  userId: string,
): ReadonlySet<PermissionCode> {
  const rows = ormOf(db)
    .select({ preset: permissionSets.preset, permission: permissionSetPermissions.permission })
    .from(userPermissionSets)
    .innerJoin(
      permissionSets,
      and(
        eq(permissionSets.workshopId, userPermissionSets.workshopId),
        eq(permissionSets.id, userPermissionSets.permissionSetId),
      ),
    )
    .leftJoin(
      permissionSetPermissions,
      eq(permissionSetPermissions.permissionSetId, permissionSets.id),
    )
    .where(
      and(eq(userPermissionSets.workshopId, workshopId), eq(userPermissionSets.userId, userId)),
    )
    .all();
  const granted = new Set<PermissionCode>();
  for (const { preset, permission } of rows) {
    if (preset !== null) {
      // A preset this release doesn't know, as after going back to an older one, grants nothing.
      if (isPreset(preset)) for (const code of presetPermissions(preset)) granted.add(code);
    } else if (permission !== null && isPermissionCode(permission)) {
      granted.add(permission);
    }
  }
  return withImpliedPermissions(granted);
}

/**
 * Compared against when no user has the login, so that a sign-in takes as long whether or not the
 * login exists, and its timing gives nothing away.
 */
let unknownUserHash: Promise<string> | undefined;

/**
 * Makes what an unknown login is compared against, ahead of the first sign-in, so that the first
 * takes no longer than any other.
 */
export function prepareSignIn(): void {
  unknownUserHash ??= hashPassword(newToken());
  // Awaited by every sign-in; until then, a failure must not end the process.
  unknownUserHash.catch(() => undefined);
}

/**
 * Where a sign-in happens: on a paired device, or in a browser that isn't paired yet, which the
 * sign-in pairs as a PC named NAME (architecture §7.3).
 */
export type SignInPlace =
  | { readonly kind: 'paired'; readonly device: Device }
  | { readonly kind: 'new-pc'; readonly name: string };

export type SignIn =
  | {
      readonly kind: 'signed-in';
      readonly token: string;
      readonly caller: Caller;
      /** The credential of the PC the sign-in paired, if it paired one. */
      readonly deviceCredential?: string;
    }
  | { readonly kind: 'refused' };

/**
 * The workshop a browser that isn't paired signs in to: the server's only one (CLAUDE.md, one
 * install serves one workshop). Undefined before the setup, or should there ever be more.
 */
function onlyWorkshop(db: Sqlite): string | undefined {
  const all = ormOf(db).select({ id: workshops.id }).from(workshops).limit(2).all();
  return all.length === 1 ? all[0]?.id : undefined;
}

/**
 * Signs a user in at PLACE (AUTH-001): checks the password, then opens a session. A wrong
 * password, an unknown login and a deactivated user are refused alike. Both outcomes go into the
 * audit log, never with the password or the login that was tried: a refusal names the account
 * tried, if it exists, and otherwise the device, or, in a browser that isn't paired, the workshop.
 *
 * In a browser that isn't paired, a sign-in that succeeds pairs it first, as a PC with a new
 * credential, in the same transaction as the session (architecture §7.3).
 *
 * On a paired device, a sign-in that succeeds ends the session REPLACING, the token the request
 * carried, if it is still live on the device: a browser keeps one session cookie, which the new
 * session overwrites.
 */
export async function signIn(
  db: Sqlite,
  place: SignInPlace,
  attempt: { readonly login: string; readonly password: string },
  now: number,
  settings: AuthSettings,
  replacing?: string,
): Promise<SignIn> {
  const orm = ormOf(db);
  const login = normalizeLogin(attempt.login);
  const workshopId = place.kind === 'paired' ? place.device.workshopId : onlyWorkshop(db);
  const found =
    workshopId === undefined
      ? undefined
      : orm
          .select()
          .from(users)
          .where(and(eq(users.workshopId, workshopId), eq(users.login, login)))
          .get();
  unknownUserHash ??= hashPassword(newToken());
  // scrypt runs before the transaction: nothing is awaited inside one (CLAUDE.md).
  const matches = await verifyPassword(
    attempt.password,
    found?.passwordHash ?? (await unknownUserHash),
  );

  return transaction(db, (): SignIn => {
    // Read again: the user may have been deactivated, or their password changed, while scrypt ran.
    const user =
      found === undefined
        ? undefined
        : orm.select().from(users).where(eq(users.id, found.id)).get();
    const changed = user !== undefined && user.passwordHash !== found?.passwordHash;
    if (workshopId === undefined || !matches || user?.status !== 'active' || changed) {
      // Before the setup, there is no workshop whose log could keep it.
      if (workshopId !== undefined) {
        recordAudit(db, {
          workshopId,
          at: now,
          deviceId: place.kind === 'paired' ? place.device.id : undefined,
          action: 'auth.sign_in_refused',
          ...(user !== undefined
            ? { entityType: 'user', entityId: user.id }
            : place.kind === 'paired'
              ? { entityType: 'device', entityId: place.device.id }
              : { entityType: 'workshop', entityId: workshopId }),
        });
      }
      return { kind: 'refused' };
    }
    const paired =
      place.kind === 'paired'
        ? { device: place.device, credential: undefined }
        : pairPc(db, { workshopId, name: place.name, actorId: user.id }, now);
    const { device } = paired;
    const audited = { workshopId, at: now, deviceId: device.id };
    const token = newToken();
    const session = {
      id: newId(now),
      workshopId,
      userId: user.id,
      deviceId: device.id,
      tokenHash: hashToken(token),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + settings.sessionMaxMs,
    };
    const replaced =
      replacing === undefined || place.kind === 'new-pc'
        ? undefined
        : orm
            .select({ id: sessions.id })
            .from(sessions)
            .where(
              and(
                eq(sessions.tokenHash, hashToken(replacing)),
                eq(sessions.deviceId, device.id),
                isNull(sessions.endedAt),
              ),
            )
            .get();
    if (replaced !== undefined) {
      orm.update(sessions).set({ endedAt: now }).where(eq(sessions.id, replaced.id)).run();
      recordAudit(db, {
        ...audited,
        actorId: user.id,
        action: 'auth.session_replaced',
        entityType: 'session',
        entityId: replaced.id,
      });
    }
    orm.insert(sessions).values(session).run();
    // Its credential reached the server, as on any signed-in request. A PC paired just now is seen
    // as of its pairing.
    if (place.kind === 'paired') {
      orm.update(devices).set({ lastSeenAt: now }).where(eq(devices.id, device.id)).run();
    }
    recordAudit(db, {
      ...audited,
      actorId: user.id,
      action: 'auth.signed_in',
      entityType: 'session',
      entityId: session.id,
    });
    return {
      kind: 'signed-in',
      token,
      ...(paired.credential === undefined ? {} : { deviceCredential: paired.credential }),
      caller: {
        workshopId,
        device: { id: device.id, kind: device.kind },
        session: { id: session.id, expiresAt: session.expiresAt },
        user: { id: user.id, login: user.login, displayName: user.displayName },
        permissions: permissionsOf(db, workshopId, user.id),
        mustChangePassword: user.mustChangePassword,
      },
    };
  });
}

/**
 * Pairs a browser as a PC, as its user signs in (architecture §7.3): a device with a new
 * credential, of which it keeps the hash, seen now, since its user signed in on it, though its
 * credential only leaves with the sign-in's answer. Inside the sign-in's transaction.
 */
function pairPc(
  db: Sqlite,
  pc: { readonly workshopId: string; readonly name: string; readonly actorId: string },
  now: number,
): { readonly device: Device; readonly credential: string } {
  const credential = newToken();
  const device = ormOf(db)
    .insert(devices)
    .values({
      id: newId(now),
      workshopId: pc.workshopId,
      kind: 'pc',
      name: pc.name,
      credentialHash: hashToken(credential),
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
  recordAudit(db, {
    workshopId: pc.workshopId,
    at: now,
    actorId: pc.actorId,
    deviceId: device.id,
    action: 'device.paired',
    entityType: 'device',
    entityId: device.id,
  });
  return { device, credential };
}

/** Ends the caller's session: signing out. */
export function signOut(db: Sqlite, caller: Caller, now: number): void {
  transaction(db, () => {
    ormOf(db)
      .update(sessions)
      .set({ endedAt: now })
      .where(eq(sessions.id, caller.session.id))
      .run();
    recordAudit(db, {
      workshopId: caller.workshopId,
      at: now,
      actorId: caller.user.id,
      deviceId: caller.device.id,
      action: 'auth.signed_out',
      entityType: 'session',
      entityId: caller.session.id,
    });
  });
}
