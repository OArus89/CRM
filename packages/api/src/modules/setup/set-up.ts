import { newId, ormOf, recordAudit, schema, transaction, type Sqlite } from '@motoservice/db';
import { DEFAULT_OWNER, PRESETS } from '@motoservice/domain';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import type { Caller } from '../../platform/auth/caller.ts';
import { hashPassword } from '../../platform/auth/secrets.ts';

const { devices, permissionSets, sessions, userPermissionSets, users, workshops } = schema;

/**
 * What a new server calls its workshop and its owner until the owner finishes the setup, which
 * offers to change them (architecture §6, First run).
 */
export const DEFAULT_WORKSHOP = { name: 'MotoService', timezone: 'Europe/Moscow' } as const;
export const DEFAULT_OWNER_NAME = 'Admin';

/**
 * Where the server is in its setup (architecture §6, First run):
 * - `needed`: it was never finished. The server holds only the owner it made with the default
 *   password (or no workshop at all, before its first start ends), and that owner must choose one
 *   by finishing it;
 * - `done`: it was (isSetUp).
 */
export type SetupStage = 'needed' | 'done';

export function setupStage(db: Sqlite): SetupStage {
  return isSetUp(db) ? 'done' : 'needed';
}

/**
 * Whether DB is of a server whose setup is done (docs/modules/users.md, Data): a user has chosen a
 * password, or the setup was finished, though every user may have a temporary password since, as
 * after a restore that brings back passwords reset since. The owner who finished the setup either
 * has a recovery code, as every server before #93 gave them, or the audit log records the finish.
 * It reads a database of any version, such as a backup's before its migrations run, and checks
 * each only where its column exists: one from before the default owner (migration 0005) is set up
 * once it holds a workshop, as a server then made one only as its owner set it up.
 */
export function isSetUp(db: Sqlite): boolean {
  const columns = new Set(
    db
      .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('users')")
      .all()
      .map(({ name }) => name),
  );
  if (!columns.has('must_change_password')) {
    return db.prepare('SELECT 1 FROM workshops LIMIT 1').get() !== undefined;
  }
  const holds = (query: string): boolean => db.prepare(query).get() !== undefined;
  return (
    holds('SELECT 1 FROM users WHERE must_change_password = 0 LIMIT 1') ||
    (columns.has('recovery_code_hash') &&
      holds('SELECT 1 FROM users WHERE recovery_code_hash IS NOT NULL LIMIT 1')) ||
    // By its entity, the workshop, through the audit index: GET /setup, which anyone may ask,
    // never scans the log.
    holds(
      `SELECT 1 FROM workshops WHERE EXISTS (
         SELECT 1 FROM audit_log
         WHERE audit_log.workshop_id = workshops.id AND audit_log.entity_type = 'workshop'
           AND audit_log.entity_id = workshops.id AND audit_log.action = 'setup.finished'
       ) LIMIT 1`,
    )
  );
}

function hasWorkshop(db: Sqlite): boolean {
  return ormOf(db).select({ id: workshops.id }).from(workshops).limit(1).get() !== undefined;
}

/**
 * Sets up a server that has no workshop yet (AUTH-005, architecture §6, First run), in one
 * transaction: the workshop, with RUB as its currency, and its preset permission sets; and its
 * owner, who holds the owner preset and signs in with the default login and password
 * (DEFAULT_OWNER), which they must change first. It does nothing to a server that has a workshop,
 * so the server runs it at every start, before it listens. True when it set the server up.
 */
export async function createDefaultSetup(db: Sqlite, now: number): Promise<boolean> {
  if (hasWorkshop(db)) return false;
  // scrypt runs before the transaction: nothing is awaited inside one (CLAUDE.md).
  const passwordHash = await hashPassword(DEFAULT_OWNER.password);
  return transaction(db, () => {
    if (hasWorkshop(db)) return false;
    const orm = ormOf(db);
    const stamps = { createdAt: now, updatedAt: now };
    const workshopId = newId(now);
    orm
      .insert(workshops)
      .values({ id: workshopId, ...DEFAULT_WORKSHOP, currency: 'RUB', ...stamps })
      .run();
    const ownerSetId = newId(now);
    orm
      .insert(permissionSets)
      .values(
        PRESETS.map((preset) => ({
          id: preset === 'owner' ? ownerSetId : newId(now),
          workshopId,
          preset,
          ...stamps,
        })),
      )
      .run();
    const userId = newId(now);
    orm
      .insert(users)
      .values({
        id: userId,
        workshopId,
        login: DEFAULT_OWNER.login,
        displayName: DEFAULT_OWNER_NAME,
        passwordHash,
        mustChangePassword: true,
        ...stamps,
      })
      .run();
    orm
      .insert(userPermissionSets)
      .values({ workshopId, userId, permissionSetId: ownerSetId })
      .run();
    // Nobody is the author: the server set itself up.
    recordAudit(db, {
      workshopId,
      at: now,
      action: 'workshop.created',
      entityType: 'workshop',
      entityId: workshopId,
    });
    recordAudit(db, {
      workshopId,
      at: now,
      action: 'user.created',
      entityType: 'user',
      entityId: userId,
    });
    return true;
  });
}

/** What finishing the setup takes, checked: the zone as the time zone database spells it, and the login normalized. */
export interface SetupDetails {
  readonly workshop: { readonly name: string; readonly timezone: string };
  readonly owner: {
    readonly displayName: string;
    readonly login: string;
    readonly password: string;
  };
}

export type FinishedSetup =
  | { readonly kind: 'finished'; readonly caller: Caller }
  /** The setup is done, or the caller isn't the owner who must choose a password. */
  | { readonly kind: 'already-set-up' }
  /** The caller may not manage users, as the owner the server made may: no owner at all. */
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'login-taken' };

/**
 * Finishes the setup (AUTH-005, architecture §6, First run), in one transaction: CALLER, the owner
 * the server made, chooses their password, and names the workshop, its time zone and themselves,
 * and their login. Their other sessions end, since the default password opened them; the one they
 * finish it in goes on. A caller who may not manage users, such as a user with a temporary
 * password the owner gave them, is no owner, and finishes nothing.
 */
export async function finishSetup(
  db: Sqlite,
  caller: Caller,
  details: SetupDetails,
  now: number,
): Promise<FinishedSetup> {
  // scrypt runs before the transaction: nothing is awaited inside one (CLAUDE.md).
  const passwordHash = await hashPassword(details.owner.password);
  return transaction(db, (): FinishedSetup => {
    const orm = ormOf(db);
    // Read inside: someone may have finished it while scrypt ran.
    const owner = orm
      .select()
      .from(users)
      .where(and(eq(users.workshopId, caller.workshopId), eq(users.id, caller.user.id)))
      .get();
    if (setupStage(db) === 'done' || owner?.mustChangePassword !== true) {
      return { kind: 'already-set-up' };
    }
    if (!caller.permissions.has('users.manage')) return { kind: 'forbidden' };
    const taken = orm
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.workshopId, caller.workshopId),
          eq(users.login, details.owner.login),
          ne(users.id, owner.id),
        ),
      )
      .get();
    if (taken !== undefined) return { kind: 'login-taken' };

    orm
      .update(workshops)
      .set({ ...details.workshop, version: sql`${workshops.version} + 1`, updatedAt: now })
      .where(eq(workshops.id, caller.workshopId))
      .run();
    orm
      .update(users)
      .set({
        login: details.owner.login,
        displayName: details.owner.displayName,
        passwordHash,
        mustChangePassword: false,
        version: sql`${users.version} + 1`,
        updatedAt: now,
      })
      .where(eq(users.id, owner.id))
      .run();
    orm
      .update(sessions)
      .set({ endedAt: now })
      .where(
        and(
          eq(sessions.workshopId, caller.workshopId),
          eq(sessions.userId, owner.id),
          ne(sessions.id, caller.session.id),
          isNull(sessions.endedAt),
        ),
      )
      .run();
    // Every other device: a browser that signed in as admin meanwhile, whoever knew the default
    // password. Revoked, it pairs again as it signs in, as any new browser does, and its failed
    // sign-ins count apart from the workshop's devices (architecture §10). No phone can be paired
    // before the setup, as the owner can ask for no pairing code, so none has codes to end.
    const otherDevices = and(
      eq(devices.workshopId, caller.workshopId),
      ne(devices.id, caller.device.id),
      isNull(devices.revokedAt),
    );
    const revoked = orm.select({ id: devices.id }).from(devices).where(otherDevices).all();
    orm
      .update(devices)
      .set({ revokedAt: now, version: sql`${devices.version} + 1`, updatedAt: now })
      .where(otherDevices)
      .run();
    orm
      .update(sessions)
      .set({ endedAt: now })
      .where(
        and(
          eq(sessions.workshopId, caller.workshopId),
          ne(sessions.deviceId, caller.device.id),
          isNull(sessions.endedAt),
        ),
      )
      .run();
    const audited = {
      workshopId: caller.workshopId,
      at: now,
      actorId: owner.id,
      deviceId: caller.device.id,
    };
    recordAudit(db, {
      ...audited,
      action: 'setup.finished',
      entityType: 'workshop',
      entityId: caller.workshopId,
    });
    recordAudit(db, {
      ...audited,
      action: 'user.password_changed',
      entityType: 'user',
      entityId: owner.id,
    });
    for (const { id } of revoked) {
      recordAudit(db, { ...audited, action: 'device.revoked', entityType: 'device', entityId: id });
    }
    return {
      kind: 'finished',
      caller: {
        ...caller,
        user: { id: owner.id, login: details.owner.login, displayName: details.owner.displayName },
        mustChangePassword: false,
      },
    };
  });
}
