import { newId, ormOf, recordAudit, schema, transaction, type Sqlite } from '@motoservice/db';
import { and, eq, isNull } from 'drizzle-orm';
import type { Session } from '@motoservice/contracts';
import {
  isPermissionCode,
  isPreset,
  normalizeLogin,
  presetPermissions,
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
}

/**
 * What a client learns about its caller: who is signed in, in which workshop, what they may do,
 * and until when.
 */
export function sessionOf(db: Sqlite, caller: Caller): Session {
  const workshop = ormOf(db)
    .select({ name: workshops.name, timezone: workshops.timezone })
    .from(workshops)
    .where(eq(workshops.id, caller.workshopId))
    .get();
  if (workshop === undefined) throw new Error("The caller's workshop does not exist");
  return {
    user: caller.user,
    workshop,
    permissions: [...caller.permissions].sort(),
    expiresAt: caller.session.expiresAt,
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
    },
  };
}

/** Every permission a user holds through their sets: presets' from the code, others' from rows. */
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
  return granted;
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

export type SignIn =
  | { readonly kind: 'signed-in'; readonly token: string; readonly caller: Caller }
  | { readonly kind: 'refused' };

/**
 * Signs a user in on DEVICE (AUTH-001): checks the password, then opens a session. A wrong
 * password, an unknown login and a deactivated user are refused alike. Both outcomes go into the
 * audit log, never with the password or the login that was tried: a refusal names the account
 * tried, if it exists, and otherwise the device.
 *
 * A sign-in that succeeds ends the session REPLACING, the token the request carried, if it is
 * still live on the device: a browser keeps one session cookie, which the new session overwrites.
 */
export async function signIn(
  db: Sqlite,
  device: Device,
  attempt: { readonly login: string; readonly password: string },
  now: number,
  settings: AuthSettings,
  replacing?: string,
): Promise<SignIn> {
  const orm = ormOf(db);
  const login = normalizeLogin(attempt.login);
  const found = orm
    .select()
    .from(users)
    .where(and(eq(users.workshopId, device.workshopId), eq(users.login, login)))
    .get();
  unknownUserHash ??= hashPassword(newToken());
  // scrypt runs before the transaction: nothing is awaited inside one (CLAUDE.md).
  const matches = await verifyPassword(
    attempt.password,
    found?.passwordHash ?? (await unknownUserHash),
  );
  const audited = { workshopId: device.workshopId, at: now, deviceId: device.id };

  return transaction(db, (): SignIn => {
    // Read again: the user may have been deactivated while scrypt ran.
    const user =
      found === undefined
        ? undefined
        : orm.select().from(users).where(eq(users.id, found.id)).get();
    if (!matches || user?.status !== 'active') {
      recordAudit(db, {
        ...audited,
        action: 'auth.sign_in_refused',
        ...(user === undefined
          ? { entityType: 'device', entityId: device.id }
          : { entityType: 'user', entityId: user.id }),
      });
      return { kind: 'refused' };
    }
    const token = newToken();
    const session = {
      id: newId(now),
      workshopId: device.workshopId,
      userId: user.id,
      deviceId: device.id,
      tokenHash: hashToken(token),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + settings.sessionMaxMs,
    };
    const replaced =
      replacing === undefined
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
    // Its credential reached the server, as on any signed-in request.
    orm.update(devices).set({ lastSeenAt: now }).where(eq(devices.id, device.id)).run();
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
      caller: {
        workshopId: device.workshopId,
        device: { id: device.id, kind: device.kind },
        session: { id: session.id, expiresAt: session.expiresAt },
        user: { id: user.id, login: user.login, displayName: user.displayName },
        permissions: permissionsOf(db, device.workshopId, user.id),
      },
    };
  });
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
