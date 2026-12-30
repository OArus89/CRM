import { newId, ormOf, recordAudit, schema, transaction, type Sqlite } from '@motoservice/db';
import { PRESETS } from '@motoservice/domain';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { permissionsOf, type AuthSettings, type Caller } from '../../platform/auth/caller.ts';
import { newCode, RECOVERY_CODE_GROUPS } from '../../platform/auth/codes.ts';
import { hashPassword, hashToken, newToken } from '../../platform/auth/secrets.ts';

const { devices, permissionSets, sessions, userPermissionSets, users, workshops } = schema;

/**
 * Where the server is in its setup (architecture §6, First run):
 * - `needed`: its database holds no workshop yet;
 * - `pending`: it is set up, but no device has reached it with its credential since, so the answer
 *   to the setup may never have reached the PC. Its setup code still works, and a setup with it
 *   replaces this one;
 * - `done`: a device has, and the setup code is spent.
 */
export type SetupStage = 'needed' | 'pending' | 'done';

export function setupStage(db: Sqlite): SetupStage {
  const orm = ormOf(db);
  if (orm.select({ id: workshops.id }).from(workshops).limit(1).get() === undefined) {
    return 'needed';
  }
  // A device's last_seen_at stays empty until its credential first reaches the server.
  const seen = orm
    .select({ id: devices.id })
    .from(devices)
    .where(isNotNull(devices.lastSeenAt))
    .limit(1)
    .get();
  return seen === undefined ? 'pending' : 'done';
}

/**
 * What setting up needs, checked: the zone as the time zone database spells it, and the login
 * normalized.
 */
export interface Setup {
  readonly workshop: { readonly name: string; readonly timezone: string };
  readonly owner: {
    readonly displayName: string;
    readonly login: string;
    readonly password: string;
  };
  readonly device: { readonly name: string };
}

export type SetUp =
  | {
      readonly kind: 'set-up';
      /** Whether it replaced a setup that no device had used yet. */
      readonly replaced: boolean;
      readonly caller: Caller;
      /** The credential of the PC that set the server up, now its first device. */
      readonly deviceCredential: string;
      readonly sessionToken: string;
      /** The owner's recovery code: shown once, kept only as a hash. */
      readonly recoveryCode: string;
    }
  | { readonly kind: 'already-set-up' };

/** An audit entry to record: its action, and the entity it is about. */
type Audited = readonly [action: string, entityType: string, entityId: string];

interface Owner {
  readonly workshopId: string;
  readonly userId: string;
  readonly audited: readonly Audited[];
}

interface OwnerSecrets {
  readonly passwordHash: string;
  readonly recoveryCodeHash: string;
}

/**
 * Sets the server up (AUTH-005, architecture §6, First run), all in one transaction: the workshop,
 * with RUB as its currency, and its preset permission sets; the owner, who holds the owner preset
 * and a recovery code; the PC that sent the setup, paired as the first device; and the owner's
 * session on it.
 *
 * Until a device reaches the server with its credential, a setup replaces the one before it, as
 * the PC may never have got the answer: the workshop and the owner take the new details, password
 * and recovery code, and the devices paired before are revoked. Once one has, a setup is refused.
 */
export async function setUp(
  db: Sqlite,
  setup: Setup,
  now: number,
  settings: AuthSettings,
): Promise<SetUp> {
  const recoveryCode = newCode(RECOVERY_CODE_GROUPS);
  // scrypt runs before the transaction: nothing is awaited inside one (CLAUDE.md). The recovery
  // code is hashed without its hyphens, so that it can be read later however it is typed.
  const [passwordHash, recoveryCodeHash] = await Promise.all([
    hashPassword(setup.owner.password),
    hashPassword(recoveryCode.replaceAll('-', '')),
  ]);
  const secrets = { passwordHash, recoveryCodeHash };
  const deviceCredential = newToken();
  const sessionToken = newToken();

  return transaction(db, (): SetUp => {
    // Checked again inside: a device may have reached the server while scrypt ran.
    const stage = setupStage(db);
    if (stage === 'done') return { kind: 'already-set-up' };
    const owner =
      stage === 'needed'
        ? createWorkshop(db, setup, secrets, now)
        : replacePendingSetup(db, setup, secrets, now);
    if (owner === undefined) return { kind: 'already-set-up' };
    const { workshopId, userId } = owner;
    const orm = ormOf(db);
    const deviceId = newId(now);
    orm
      .insert(devices)
      .values({
        id: deviceId,
        workshopId,
        kind: 'pc',
        name: setup.device.name,
        credentialHash: hashToken(deviceCredential),
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const session = {
      id: newId(now),
      workshopId,
      userId,
      deviceId,
      tokenHash: hashToken(sessionToken),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + settings.sessionMaxMs,
    };
    orm.insert(sessions).values(session).run();

    const audited = { workshopId, at: now, actorId: userId, deviceId };
    for (const [action, entityType, entityId] of [
      ...owner.audited,
      ['device.paired', 'device', deviceId],
      ['auth.signed_in', 'session', session.id],
    ] as const) {
      recordAudit(db, { ...audited, action, entityType, entityId });
    }
    return {
      kind: 'set-up',
      replaced: stage === 'pending',
      deviceCredential,
      sessionToken,
      recoveryCode,
      caller: {
        workshopId,
        device: { id: deviceId, kind: 'pc' },
        session: { id: session.id, expiresAt: session.expiresAt },
        user: { id: userId, login: setup.owner.login, displayName: setup.owner.displayName },
        permissions: permissionsOf(db, workshopId, userId),
      },
    };
  });
}

/** The workshop, its preset permission sets, and its owner, who holds the owner preset. */
function createWorkshop(db: Sqlite, setup: Setup, secrets: OwnerSecrets, now: number): Owner {
  const orm = ormOf(db);
  const stamps = { createdAt: now, updatedAt: now };
  const workshopId = newId(now);
  orm
    .insert(workshops)
    .values({ id: workshopId, ...setup.workshop, currency: 'RUB', ...stamps })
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
      login: setup.owner.login,
      displayName: setup.owner.displayName,
      ...secrets,
      ...stamps,
    })
    .run();
  orm.insert(userPermissionSets).values({ workshopId, userId, permissionSetId: ownerSetId }).run();
  return {
    workshopId,
    userId,
    audited: [
      ['workshop.created', 'workshop', workshopId],
      ['user.created', 'user', userId],
    ],
  };
}

/**
 * The pending setup's workshop and owner, with the new details and secrets; its devices, which
 * never reached the server, revoked, and their sessions ended. Undefined if the server holds more
 * than a setup makes, which a pending server never does.
 */
function replacePendingSetup(
  db: Sqlite,
  setup: Setup,
  secrets: OwnerSecrets,
  now: number,
): Owner | undefined {
  const orm = ormOf(db);
  const all = orm.select({ id: workshops.id }).from(workshops).all();
  const workshopId = all.length === 1 ? all[0]?.id : undefined;
  if (workshopId === undefined) return undefined;
  const owners = orm
    .select({ id: users.id })
    .from(users)
    .where(eq(users.workshopId, workshopId))
    .all();
  const userId = owners.length === 1 ? owners[0]?.id : undefined;
  if (userId === undefined) return undefined;

  orm
    .update(workshops)
    .set({ ...setup.workshop, version: sql`${workshops.version} + 1`, updatedAt: now })
    .where(eq(workshops.id, workshopId))
    .run();
  orm
    .update(users)
    .set({
      login: setup.owner.login,
      displayName: setup.owner.displayName,
      ...secrets,
      version: sql`${users.version} + 1`,
      updatedAt: now,
    })
    .where(eq(users.id, userId))
    .run();
  const unrevoked = and(eq(devices.workshopId, workshopId), isNull(devices.revokedAt));
  const revoked = orm.select({ id: devices.id }).from(devices).where(unrevoked).all();
  orm
    .update(devices)
    .set({ revokedAt: now, version: sql`${devices.version} + 1`, updatedAt: now })
    .where(unrevoked)
    .run();
  orm
    .update(sessions)
    .set({ endedAt: now })
    .where(and(eq(sessions.workshopId, workshopId), isNull(sessions.endedAt)))
    .run();
  return {
    workshopId,
    userId,
    audited: [
      ['setup.repeated', 'workshop', workshopId],
      ...revoked.map(({ id }): Audited => ['device.revoked', 'device', id]),
    ],
  };
}
