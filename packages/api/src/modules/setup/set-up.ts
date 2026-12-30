import { newId, ormOf, recordAudit, schema, transaction, type Sqlite } from '@motoservice/db';
import { PRESETS } from '@motoservice/domain';
import { permissionsOf, type AuthSettings, type Caller } from '../../platform/auth/caller.ts';
import { newCode, RECOVERY_CODE_GROUPS } from '../../platform/auth/codes.ts';
import { hashPassword, hashToken, newToken } from '../../platform/auth/secrets.ts';

const { devices, permissionSets, sessions, userPermissionSets, users, workshops } = schema;

/** Whether the server is set up: whether its database holds a workshop. */
export function isSetUp(db: Sqlite): boolean {
  return ormOf(db).select({ id: workshops.id }).from(workshops).limit(1).get() !== undefined;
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
      readonly caller: Caller;
      /** The credential of the PC that set the server up, now its first device. */
      readonly deviceCredential: string;
      readonly sessionToken: string;
      /** The owner's recovery code: shown once, kept only as a hash. */
      readonly recoveryCode: string;
    }
  | { readonly kind: 'already-set-up' };

/**
 * Sets the server up (AUTH-005, architecture §6, First run), all in one transaction: the workshop,
 * with RUB as its currency, and its preset permission sets; the owner, who holds the owner preset
 * and a recovery code; the PC that sent the setup, paired as the first device; and the owner's
 * session on it. Refused if the server is set up already, even by a setup that ran meanwhile.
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
  const deviceCredential = newToken();
  const sessionToken = newToken();

  return transaction(db, (): SetUp => {
    // Checked again inside: of two setups at once, only one gets this far.
    if (isSetUp(db)) return { kind: 'already-set-up' };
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
        passwordHash,
        recoveryCodeHash,
        ...stamps,
      })
      .run();
    orm
      .insert(userPermissionSets)
      .values({ workshopId, userId, permissionSetId: ownerSetId })
      .run();
    const deviceId = newId(now);
    orm
      .insert(devices)
      .values({
        id: deviceId,
        workshopId,
        kind: 'pc',
        name: setup.device.name,
        credentialHash: hashToken(deviceCredential),
        lastSeenAt: now,
        ...stamps,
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
      ['workshop.created', 'workshop', workshopId],
      ['user.created', 'user', userId],
      ['device.paired', 'device', deviceId],
      ['auth.signed_in', 'session', session.id],
    ] as const) {
      recordAudit(db, { ...audited, action, entityType, entityId });
    }
    return {
      kind: 'set-up',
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
