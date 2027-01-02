import type {
  CreateUserRequest,
  PermissionSet,
  PermissionSetList,
  ResetPasswordRequest,
  Session,
  UpdateUserRequest,
  User,
  UserList,
  UserPermissionSet,
  UserSession,
  UserStatusRequest,
  UserSummary,
} from '@motoservice/contracts';
import {
  isUniqueViolation,
  newId,
  ormOf,
  postedResult,
  postOnce,
  recordAudit,
  schema,
  transaction,
  updateVersioned,
  type Sqlite,
} from '@motoservice/db';
import {
  isPreset,
  isValidLogin,
  nameKey,
  normalizeLogin,
  PERMISSIONS,
  PRESETS,
  presetPermissions,
  singleLine,
  type PermissionCode,
} from '@motoservice/domain';
import { and, desc, eq, gt, inArray, isNull, ne } from 'drizzle-orm';
import {
  permissionsOf,
  sessionOf,
  type AuthSettings,
  type Caller,
} from '../../platform/auth/caller.ts';
import type { OwnPasswordLimit } from '../../platform/auth/own-password.ts';
import { hashPassword, verifyPassword } from '../../platform/auth/secrets.ts';
import { refusals, type Outcome as OutcomeOf } from '../../platform/refusals.ts';
import { isSetUp } from '../setup/set-up.ts';

const {
  devices,
  pairingCodes,
  permissionSetPermissions,
  permissionSets,
  sessions,
  userPermissionSets,
  users,
} = schema;

type UserRow = typeof users.$inferSelect;

/** Why a use case of users refused, which its route answers as an error. */
export type Refusal =
  | { readonly kind: 'not-found' }
  | { readonly kind: 'session-not-found' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'invalid-login' }
  | { readonly kind: 'blank-name' }
  | { readonly kind: 'repeated-sets' }
  | { readonly kind: 'set-not-found' }
  | { readonly kind: 'login-taken' }
  | { readonly kind: 'own-account' }
  | { readonly kind: 'last-owner' }
  /** A change to the owners sent no callerPassword (decision 4). */
  | { readonly kind: 'confirmation-required' }
  /** The caller's own password, to change it or to confirm, is wrong. */
  | { readonly kind: 'wrong-password' }
  /** Too many wrong ones: the next check is taken in RETRY_AFTER_MS. */
  | { readonly kind: 'rate-limited'; readonly retryAfterMs: number }
  | { readonly kind: 'same-password' }
  /** The server waits for its setup, which is how its owner chooses a password. */
  | { readonly kind: 'setup-required' }
  /** The caller lost their session, or their account, since the request was authenticated. */
  | { readonly kind: 'signed-out' }
  | { readonly kind: 'password-change-required' }
  | { readonly kind: 'forbidden' };

/** What a use case did, or why it refused. */
export type Outcome<T> = OutcomeOf<T, Refusal>;

const userRefusals = refusals<Refusal>();

/** Refuses with REFUSAL, rolling back what the use case did (platform/refusals.ts). */
const refuse: (refusal: Refusal) => never = userRefusals.refuse;

const { outcomeOf, outcomeOfAsync } = userRefusals;

/** What the use cases of users need besides their request. */
export interface UsersContext {
  readonly db: Sqlite;
  /** How long sessions last: a user's card lists the live ones. */
  readonly auth: AuthSettings;
  /** The one limit on guesses of a signed-in user's own password. */
  readonly ownPassword: OwnPasswordLimit;
}

// ---------------------------------------------------------------------------------------------
// Reading

/** A permission set of the workshop, as the lists show it. */
interface SetRow {
  readonly id: string;
  readonly preset: string | null;
  readonly name: string | null;
  readonly version: number;
}

/**
 * Where a set comes in GET /permission-sets: the presets first, in the catalog's order, then any
 * preset this release doesn't know, as after going back to an older one, then the sets the
 * workshop made, by name.
 */
function setRank(set: SetRow): readonly [number, string, string] {
  if (set.preset === null) return [PRESETS.length + 1, nameKey(set.name ?? ''), set.id];
  const index = isPreset(set.preset) ? PRESETS.indexOf(set.preset) : PRESETS.length;
  return [index, set.preset, set.id];
}

function bySetRank(a: SetRow, b: SetRow): number {
  const [rankA, keyA, idA] = setRank(a);
  const [rankB, keyB, idB] = setRank(b);
  return rankA - rankB || compare(keyA, keyB) || compare(idA, idB);
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Users in name order: by nameKey of their display names, then by id (Rules → Order). */
function byName<T extends { readonly id: string; readonly displayName: string }>(
  a: T,
  b: T,
): number {
  return compare(nameKey(a.displayName), nameKey(b.displayName)) || compare(a.id, b.id);
}

/** The workshop's permission sets, in the order GET /permission-sets lists them. */
function setsOf(db: Sqlite, workshopId: string): SetRow[] {
  return ormOf(db)
    .select({
      id: permissionSets.id,
      preset: permissionSets.preset,
      name: permissionSets.name,
      version: permissionSets.version,
    })
    .from(permissionSets)
    .where(eq(permissionSets.workshopId, workshopId))
    .all()
    .sort(bySetRank);
}

/** The id of the workshop's owner preset; undefined should it have none. */
function ownerSetOf(db: Sqlite, workshopId: string): string | undefined {
  return ormOf(db)
    .select({ id: permissionSets.id })
    .from(permissionSets)
    .where(and(eq(permissionSets.workshopId, workshopId), eq(permissionSets.preset, 'owner')))
    .get()?.id;
}

/** The ids of the sets each of the workshop's users holds, by the user's id. */
function heldSets(
  db: Sqlite,
  workshopId: string,
  userIds?: readonly string[],
): Map<string, string[]> {
  if (userIds?.length === 0) return new Map();
  const rows = ormOf(db)
    .select({ userId: userPermissionSets.userId, setId: userPermissionSets.permissionSetId })
    .from(userPermissionSets)
    .where(
      and(
        eq(userPermissionSets.workshopId, workshopId),
        userIds === undefined ? undefined : inArray(userPermissionSets.userId, [...userIds]),
      ),
    )
    .all();
  const held = new Map<string, string[]>();
  for (const { userId, setId } of rows) held.set(userId, [...(held.get(userId) ?? []), setId]);
  return held;
}

/** The ids of the sets the user USER_ID holds. */
function setIdsOf(db: Sqlite, workshopId: string, userId: string): string[] {
  return heldSets(db, workshopId, [userId]).get(userId) ?? [];
}

function userRow(db: Sqlite, workshopId: string, userId: string): UserRow | undefined {
  return ormOf(db)
    .select()
    .from(users)
    .where(and(eq(users.workshopId, workshopId), eq(users.id, userId)))
    .get();
}

/** When each of the workshop's users last signed in: when their newest session began. */
function lastSignIns(db: Sqlite, workshopId: string): Map<string, number> {
  const rows = db
    .prepare<[string], { userId: string; at: number }>(
      'SELECT user_id AS userId, max(created_at) AS at FROM sessions WHERE workshop_id = ? GROUP BY user_id',
    )
    .all(workshopId);
  return new Map(rows.map(({ userId, at }) => [userId, at]));
}

/** The summaries of the users ROWS, in name order, as the list and the card show them. */
function summariesOf(db: Sqlite, workshopId: string, rows: readonly UserRow[]): UserSummary[] {
  const sets = setsOf(db, workshopId);
  const held = heldSets(
    db,
    workshopId,
    rows.map((row) => row.id),
  );
  const signedIn = lastSignIns(db, workshopId);
  return [...rows].sort(byName).map((row) => {
    const mine = new Set(held.get(row.id) ?? []);
    return {
      id: row.id,
      login: row.login,
      displayName: row.displayName,
      status: row.status,
      permissionSets: sets
        .filter((set) => mine.has(set.id))
        .map(({ id, preset, name }): UserPermissionSet => ({ id, preset, name })),
      mustChangePassword: row.mustChangePassword,
      lastSignInAt: signedIn.get(row.id) ?? null,
      version: row.version,
    };
  });
}

/**
 * The staff of the workshop WORKSHOP_ID, in name order: the active users, or, with DEACTIVATED, the
 * others.
 */
export function listUsers(db: Sqlite, workshopId: string, deactivated: boolean): UserList {
  const rows = ormOf(db)
    .select()
    .from(users)
    .where(
      and(
        eq(users.workshopId, workshopId),
        deactivated ? ne(users.status, 'active') : eq(users.status, 'active'),
      ),
    )
    .all();
  return { users: summariesOf(db, workshopId, rows) };
}

/** Whether SESSION is live at NOW: not ended, and within its absolute and idle limits. */
function isLive(
  session: {
    readonly endedAt: number | null;
    readonly expiresAt: number;
    readonly lastSeenAt: number;
  },
  now: number,
  settings: AuthSettings,
): boolean {
  return (
    session.endedAt === null &&
    now < session.expiresAt &&
    now < session.lastSeenAt + settings.sessionIdleMs
  );
}

/** The card of the user ROW, as CALLER sees it at NOW: the summary, with their live sessions. */
function cardOf(context: UsersContext, caller: Caller, row: UserRow, now: number): User {
  const { db } = context;
  const [summary] = summariesOf(db, caller.workshopId, [row]);
  if (summary === undefined) throw new Error(`No summary of the user ${row.id}`);
  const all = ormOf(db)
    .select({
      id: sessions.id,
      createdAt: sessions.createdAt,
      lastSeenAt: sessions.lastSeenAt,
      expiresAt: sessions.expiresAt,
      endedAt: sessions.endedAt,
      device: { id: devices.id, kind: devices.kind, name: devices.name },
    })
    .from(sessions)
    .innerJoin(
      devices,
      and(eq(devices.workshopId, sessions.workshopId), eq(devices.id, sessions.deviceId)),
    )
    .where(and(eq(sessions.workshopId, caller.workshopId), eq(sessions.userId, row.id)))
    .orderBy(desc(sessions.createdAt), desc(sessions.id))
    .all();
  const lastSeenAt = all.reduce<number | null>(
    (latest, session) =>
      latest === null ? session.lastSeenAt : Math.max(latest, session.lastSeenAt),
    null,
  );
  return {
    ...summary,
    lastSeenAt,
    sessions: all
      .filter((session) => isLive(session, now, context.auth))
      .map((session): UserSession => ({
        id: session.id,
        device: session.device,
        signedInAt: session.createdAt,
        lastSeenAt: session.lastSeenAt,
        current: session.id === caller.session.id,
      })),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The card of the user USER_ID, whom a use case has just found or written. */
function cardNow(context: UsersContext, caller: Caller, userId: string, now: number): User {
  const row = userRow(context.db, caller.workshopId, userId);
  if (row === undefined) throw new Error(`The user ${userId} is not there`);
  return cardOf(context, caller, row, now);
}

/** The card of the user USER_ID of CALLER's workshop, active or deactivated. */
export function getUser(
  context: UsersContext,
  caller: Caller,
  userId: string,
  now: number,
): Outcome<User> {
  return outcomeOf(() =>
    cardOf(
      context,
      caller,
      userRow(context.db, caller.workshopId, userId) ?? refuse({ kind: 'not-found' }),
      now,
    ),
  );
}

/**
 * The permission sets of the workshop WORKSHOP_ID a user can be given, in their order, each with
 * the codes it gives, as given and never those they imply, and the users who hold it, deactivated
 * ones included, in name order.
 */
export function listPermissionSets(db: Sqlite, workshopId: string): PermissionSetList {
  const sets = setsOf(db, workshopId);
  const codes = new Map<string, string[]>();
  for (const row of ormOf(db)
    .select({
      setId: permissionSetPermissions.permissionSetId,
      permission: permissionSetPermissions.permission,
    })
    .from(permissionSetPermissions)
    .where(eq(permissionSetPermissions.workshopId, workshopId))
    .all()) {
    codes.set(row.setId, [...(codes.get(row.setId) ?? []), row.permission]);
  }
  const holders = ormOf(db)
    .select({
      setId: userPermissionSets.permissionSetId,
      id: users.id,
      displayName: users.displayName,
      status: users.status,
    })
    .from(userPermissionSets)
    .innerJoin(
      users,
      and(
        eq(users.workshopId, userPermissionSets.workshopId),
        eq(users.id, userPermissionSets.userId),
      ),
    )
    .where(eq(userPermissionSets.workshopId, workshopId))
    .all()
    .sort(byName);
  return {
    sets: sets.map((set): PermissionSet => ({
      id: set.id,
      preset: set.preset,
      name: set.name,
      permissions: permissionsGiven(set, codes.get(set.id) ?? []),
      holders: holders
        .filter((holder) => holder.setId === set.id)
        .map(({ id, displayName, status }) => ({ id, displayName, status })),
      version: set.version,
    })),
  };
}

/**
 * The codes SET gives, in the catalog's order: a preset's from the code, and the codes ROWS of a set
 * the workshop made that this release knows. A preset or a code it doesn't know gives none.
 */
function permissionsGiven(set: SetRow, rows: readonly string[]): string[] {
  if (set.preset !== null) return isPreset(set.preset) ? [...presetPermissions(set.preset)] : [];
  const given = new Set(rows);
  return PERMISSIONS.filter((code) => given.has(code));
}

/**
 * The active users of the workshop WORKSHOP_ID whose sets give them CODE, with the codes those
 * imply, as permissionsOf counts them for access, in name order: whom a module may assign work that
 * needs CODE (docs/modules/users.md, Who can be assigned to work). Work orders offer those with
 * work_orders.read, a finance user who holds work_orders.read_all included.
 */
export function activeUsersHolding(
  db: Sqlite,
  workshopId: string,
  code: PermissionCode,
): readonly { readonly id: string; readonly displayName: string }[] {
  return ormOf(db)
    .select({ id: users.id, displayName: users.displayName })
    .from(users)
    .where(and(eq(users.workshopId, workshopId), eq(users.status, 'active')))
    .all()
    .filter((user) => permissionsOf(db, workshopId, user.id).has(code))
    .sort(byName);
}

// ---------------------------------------------------------------------------------------------
// Checks shared by the changes

/**
 * Refuses unless CALLER, as the database holds them now, still has a live session and an active
 * account and, with MANAGE, has no password to change and holds users.manage (docs/modules/users.md,
 * The caller, checked again). Inside the use case's transaction: a request's authentication and its
 * transaction are apart, since scrypt runs between them.
 */
function checkCaller(context: UsersContext, caller: Caller, now: number, manage: boolean): UserRow {
  const { db } = context;
  const session = ormOf(db)
    .select({
      userId: sessions.userId,
      endedAt: sessions.endedAt,
      expiresAt: sessions.expiresAt,
      lastSeenAt: sessions.lastSeenAt,
    })
    .from(sessions)
    .where(and(eq(sessions.workshopId, caller.workshopId), eq(sessions.id, caller.session.id)))
    .get();
  const user = userRow(db, caller.workshopId, caller.user.id);
  if (
    session === undefined ||
    session.userId !== caller.user.id ||
    !isLive(session, now, context.auth) ||
    user?.status !== 'active'
  ) {
    refuse({ kind: 'signed-out' });
  }
  if (manage) {
    if (user.mustChangePassword) refuse({ kind: 'password-change-required' });
    if (!permissionsOf(db, caller.workshopId, user.id).has('users.manage')) {
      refuse({ kind: 'forbidden' });
    }
  }
  return user;
}

/**
 * Checks CALLER_PASSWORD against CALLER's own, as a change to the owners needs (decision 4): none,
 * or an empty one, refuses without counting; a wrong one counts toward the one limit
 * (OwnPasswordLimit).
 */
async function confirm(
  context: UsersContext,
  caller: Caller,
  callerPassword: string | undefined,
  now: number,
): Promise<void> {
  if (callerPassword === undefined || callerPassword === '') {
    refuse({ kind: 'confirmation-required' });
  }
  const check = await context.ownPassword.check(context.db, caller, callerPassword, now);
  if (check.kind === 'limited') refuse({ kind: 'rate-limited', retryAfterMs: check.retryAfterMs });
  if (check.kind === 'wrong') refuse({ kind: 'wrong-password' });
}

/** A login as a user keeps it (normalizeLogin), once it is one a new account may have. */
function loginOf(sent: string): string {
  if (!isValidLogin(sent)) refuse({ kind: 'invalid-login' });
  return normalizeLogin(sent);
}

/** A display name as a user keeps it: on one line (singleLine), with something to see in it. */
function displayNameOf(sent: string): string {
  const name = singleLine(sent);
  if (name === '') refuse({ kind: 'blank-name' });
  return name;
}

/** SENT, the sets a user is given, once none repeats. */
function setIdsFrom(sent: readonly string[]): readonly string[] {
  if (new Set(sent).size !== sent.length) refuse({ kind: 'repeated-sets' });
  return sent;
}

/** Refuses unless each of SET_IDS names a set of the workshop WORKSHOP_ID. */
function checkSetsExist(db: Sqlite, workshopId: string, setIds: readonly string[]): void {
  const found = ormOf(db)
    .select({ id: permissionSets.id })
    .from(permissionSets)
    .where(and(eq(permissionSets.workshopId, workshopId), inArray(permissionSets.id, [...setIds])))
    .all();
  if (found.length !== new Set(setIds).size) refuse({ kind: 'set-not-found' });
}

/** Whether a user of the workshop but EXCEPT_ID, deactivated ones included, has LOGIN. */
function loginTaken(db: Sqlite, workshopId: string, login: string, exceptId?: string): boolean {
  return (
    ormOf(db)
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.workshopId, workshopId),
          eq(users.login, login),
          exceptId === undefined ? undefined : ne(users.id, exceptId),
        ),
      )
      .get() !== undefined
  );
}

/**
 * Runs WRITE, which saves a login loginTaken found free. Should the unique index refuse it all the
 * same, the use case refuses as loginTaken would have, rolling back: the index is the backstop.
 */
function keepingLoginsUnique<T>(write: () => T): T {
  try {
    return write();
  } catch (error) {
    if (isUniqueViolation(error, [users.workshopId, users.login])) refuse({ kind: 'login-taken' });
    throw error;
  }
}

/**
 * Refuses unless the workshop still has an active user with the owner preset OWNER_SET_ID, as the
 * transaction has left it (The last owner).
 */
function checkAnOwnerRemains(db: Sqlite, workshopId: string, ownerSetId: string): void {
  const owner = ormOf(db)
    .select({ id: users.id })
    .from(users)
    .innerJoin(
      userPermissionSets,
      and(
        eq(userPermissionSets.workshopId, users.workshopId),
        eq(userPermissionSets.userId, users.id),
      ),
    )
    .where(
      and(
        eq(users.workshopId, workshopId),
        eq(users.status, 'active'),
        eq(userPermissionSets.permissionSetId, ownerSetId),
      ),
    )
    .get();
  if (owner === undefined) refuse({ kind: 'last-owner' });
}

/** Ends every live session of the user USER_ID but KEEP, if given, at NOW. */
function endSessionsOf(
  db: Sqlite,
  workshopId: string,
  userId: string,
  now: number,
  keep?: string,
): void {
  ormOf(db)
    .update(sessions)
    .set({ endedAt: now })
    .where(
      and(
        eq(sessions.workshopId, workshopId),
        eq(sessions.userId, userId),
        isNull(sessions.endedAt),
        keep === undefined ? undefined : ne(sessions.id, keep),
      ),
    )
    .run();
}

/** Who made a change and where, as the audit log records it. */
function authorOf(caller: Caller, now: number) {
  return {
    workshopId: caller.workshopId,
    at: now,
    actorId: caller.user.id,
    deviceId: caller.device.id,
  };
}

function sorted(ids: readonly string[]): string[] {
  return [...ids].sort(compare);
}

function sameSets(a: readonly string[], b: readonly string[]): boolean {
  const set = new Set(a);
  return a.length === b.length && b.every((id) => set.has(id));
}

// ---------------------------------------------------------------------------------------------
// Changes

/**
 * Adds a user to CALLER's workshop (AUTH-002): active, with the temporary password REQUEST gives,
 * which they must change as they first sign in, and the sets it gives. Once per Idempotency-Key KEY
 * (create_user): the request compared leaves out both passwords, and only the new user's id is
 * kept, so that a retry gets the user as they are now, even with another password typed. Giving
 * the owner preset needs the caller's own password (decision 4), checked before the key, retries
 * included. A login taken saves nothing, and keeps nothing for KEY.
 */
export async function createUser(
  context: UsersContext,
  caller: Caller,
  key: string,
  request: CreateUserRequest,
  now: number,
): Promise<Outcome<User>> {
  const { db } = context;
  const { workshopId } = caller;
  const created = await outcomeOfAsync(async () => {
    const login = loginOf(request.login);
    const displayName = displayNameOf(request.displayName);
    const setIds = setIdsFrom(request.permissionSetIds);
    const ownerSetId = ownerSetOf(db, workshopId);
    if (ownerSetId !== undefined && setIds.includes(ownerSetId)) {
      await confirm(context, caller, request.callerPassword, now);
    }
    // scrypt runs before the transaction: nothing is awaited inside one (CLAUDE.md).
    const passwordHash = await hashPassword(request.password);
    const compared = {
      login: request.login,
      displayName: request.displayName,
      permissionSetIds: request.permissionSetIds,
    };
    const posting = {
      workshopId,
      key,
      deviceId: caller.device.id,
      operation: 'create_user',
      request: compared,
      now,
    };
    return postOnce(db, posting, () => {
      checkCaller(context, caller, now, true);
      checkSetsExist(db, workshopId, setIds);
      if (loginTaken(db, workshopId, login)) refuse({ kind: 'login-taken' });
      const id = newId(now);
      keepingLoginsUnique(() =>
        ormOf(db)
          .insert(users)
          .values({
            id,
            workshopId,
            login,
            displayName,
            passwordHash,
            mustChangePassword: true,
            createdAt: now,
            updatedAt: now,
          })
          .run(),
      );
      ormOf(db)
        .insert(userPermissionSets)
        .values(setIds.map((permissionSetId) => ({ workshopId, userId: id, permissionSetId })))
        .run();
      recordAudit(db, {
        ...authorOf(caller, now),
        action: 'user.created',
        entityType: 'user',
        entityId: id,
        // By name only: no login or display name goes into the log.
        changes: {
          login: [null, null],
          displayName: [null, null],
          status: [null, 'active'],
          permissionSets: [null, sorted(setIds)],
        },
      });
      // Only the id: a retry gets the user as they are by then.
      return { id };
    });
  });
  if (created.kind !== 'done') return created;
  return { kind: 'done', value: cardNow(context, caller, created.value.id, now) };
}

/**
 * Changes the display name, the login and the sets REQUEST sends of the user USER_ID, active or
 * deactivated, as of the version it read. An edit that changes nothing, as the user would store
 * each field, with the sets compared as a set, answers the user as they are. Giving the owner
 * preset, taking it, or changing the login of a user who holds it needs the caller's own password
 * (decision 4); taking it from the last active owner is refused.
 */
export async function updateUser(
  context: UsersContext,
  caller: Caller,
  userId: string,
  request: UpdateUserRequest,
  now: number,
): Promise<Outcome<User>> {
  const { db } = context;
  const { workshopId } = caller;
  return outcomeOfAsync(async () => {
    const displayName =
      request.displayName === undefined ? undefined : displayNameOf(request.displayName);
    const login = request.login === undefined ? undefined : loginOf(request.login);
    const setIds =
      request.permissionSetIds === undefined ? undefined : setIdsFrom(request.permissionSetIds);

    /** What the edit changes of the user as ROW and their sets HELD have them. */
    const changeOf = (row: UserRow, held: readonly string[]) => {
      const after = {
        displayName: displayName ?? row.displayName,
        login: login ?? row.login,
        setIds: setIds ?? held,
      };
      return {
        after,
        nameChanged: after.displayName !== row.displayName,
        loginChanged: after.login !== row.login,
        setsChanged: !sameSets(after.setIds, held),
      };
    };
    const ownerSetId = ownerSetOf(db, workshopId);
    const holdsOwner = (ids: readonly string[]) =>
      ownerSetId !== undefined && ids.includes(ownerSetId);
    /** Whether the edit changes who holds the owner preset, or an owner's login. */
    const needsConfirmation = (held: readonly string[], change: ReturnType<typeof changeOf>) =>
      holdsOwner(held) !== holdsOwner(change.after.setIds) ||
      (change.loginChanged && holdsOwner(held));

    const read = userRow(db, workshopId, userId) ?? refuse({ kind: 'not-found' });
    if (read.version !== request.version) refuse({ kind: 'conflict' });
    const readHeld = setIdsOf(db, workshopId, userId);
    const readChange = changeOf(read, readHeld);
    if (setIds !== undefined && readChange.setsChanged) checkSetsExist(db, workshopId, setIds);
    const confirmed = needsConfirmation(readHeld, readChange);
    if (confirmed) await confirm(context, caller, request.callerPassword, now);

    transaction(db, () => {
      checkCaller(context, caller, now, true);
      const row = userRow(db, workshopId, userId) ?? refuse({ kind: 'not-found' });
      if (row.version !== request.version) refuse({ kind: 'conflict' });
      const held = setIdsOf(db, workshopId, userId);
      const change = changeOf(row, held);
      if (!change.nameChanged && !change.loginChanged && !change.setsChanged) return;
      if (!confirmed && needsConfirmation(held, change)) refuse({ kind: 'confirmation-required' });
      if (change.setsChanged) checkSetsExist(db, workshopId, change.after.setIds);
      if (change.loginChanged && loginTaken(db, workshopId, change.after.login, row.id)) {
        refuse({ kind: 'login-taken' });
      }
      keepingLoginsUnique(() =>
        updateVersioned(
          db,
          users,
          { workshopId, id: row.id, version: row.version },
          { displayName: change.after.displayName, login: change.after.login, updatedAt: now },
        ),
      );
      if (change.setsChanged) {
        ormOf(db)
          .delete(userPermissionSets)
          .where(
            and(
              eq(userPermissionSets.workshopId, workshopId),
              eq(userPermissionSets.userId, row.id),
            ),
          )
          .run();
        ormOf(db)
          .insert(userPermissionSets)
          .values(
            change.after.setIds.map((permissionSetId) => ({
              workshopId,
              userId: row.id,
              permissionSetId,
            })),
          )
          .run();
        if (row.status === 'active' && holdsOwner(held) && ownerSetId !== undefined) {
          checkAnOwnerRemains(db, workshopId, ownerSetId);
        }
      }
      const author = authorOf(caller, now);
      if (change.nameChanged || change.loginChanged) {
        recordAudit(db, {
          ...author,
          action: 'user.updated',
          entityType: 'user',
          entityId: row.id,
          // By name only: no login or display name goes into the log.
          changes: {
            ...(change.nameChanged && { displayName: [null, null] }),
            ...(change.loginChanged && { login: [null, null] }),
          },
        });
      }
      if (change.setsChanged) {
        recordAudit(db, {
          ...author,
          action: 'user.permission_sets_changed',
          entityType: 'user',
          entityId: row.id,
          changes: { permissionSets: [sorted(held), sorted(change.after.setIds)] },
        });
      }
    });
    return cardNow(context, caller, userId, now);
  });
}

/**
 * Gives the user USER_ID a new temporary password (AUTH-006), as of the version REQUEST read: they
 * must change it as they next sign in, and every session of theirs ends. Not the caller's own, and
 * an owner's needs the caller's own password (decision 4). When the user still has a temporary
 * password and it is the one sent, as when a lost answer is retried, the answer is the user as
 * they are, whatever the version: checked against the stored hash before the transaction, and
 * found unchanged inside it, only once any confirmation has passed.
 */
export async function resetPassword(
  context: UsersContext,
  caller: Caller,
  userId: string,
  request: ResetPasswordRequest,
  now: number,
): Promise<Outcome<User>> {
  const { db } = context;
  const { workshopId } = caller;
  return outcomeOfAsync(async () => {
    const read = userRow(db, workshopId, userId) ?? refuse({ kind: 'not-found' });
    if (read.id === caller.user.id) refuse({ kind: 'own-account' });
    const stale = read.version !== request.version;
    // Only a retry can spare a stale version its CONFLICT, and only a temporary password retries.
    if (stale && !read.mustChangePassword) refuse({ kind: 'conflict' });
    const ownerSetId = ownerSetOf(db, workshopId);
    const isOwner = (id: string) =>
      ownerSetId !== undefined && setIdsOf(db, workshopId, id).includes(ownerSetId);
    const confirmed = isOwner(read.id);
    if (confirmed) await confirm(context, caller, request.callerPassword, now);

    // scrypt runs before the transaction: nothing is awaited inside one (CLAUDE.md).
    const retried =
      read.mustChangePassword && (await verifyPassword(request.password, read.passwordHash));
    if (!retried && stale) refuse({ kind: 'conflict' });
    const passwordHash = retried ? undefined : await hashPassword(request.password);

    transaction(db, () => {
      checkCaller(context, caller, now, true);
      const row = userRow(db, workshopId, userId) ?? refuse({ kind: 'not-found' });
      // The temporary password sent, still as it was checked: nothing to do.
      if (retried && row.mustChangePassword && row.passwordHash === read.passwordHash) return;
      if (row.version !== request.version) refuse({ kind: 'conflict' });
      if (!confirmed && isOwner(row.id)) refuse({ kind: 'confirmation-required' });
      updateVersioned(
        db,
        users,
        { workshopId, id: row.id, version: row.version },
        {
          // A retry whose password changed meanwhile is handled as any reset, with the version:
          // what it read is a hash of the password sent, as the retry check found.
          passwordHash: passwordHash ?? read.passwordHash,
          mustChangePassword: true,
          updatedAt: now,
        },
      );
      endSessionsOf(db, workshopId, row.id, now);
      recordAudit(db, {
        ...authorOf(caller, now),
        action: 'user.password_reset',
        entityType: 'user',
        entityId: row.id,
        changes: { mustChangePassword: [row.mustChangePassword, true] },
      });
    });
    return cardNow(context, caller, userId, now);
  });
}

/**
 * Deactivates the user USER_ID (AUTH-003), or, with ACTIVE, reactivates them, as of the version
 * REQUEST read. Deactivating ends every session of theirs and expires the pairing codes they asked
 * for that nobody used; neither is refused for a user already so, who is answered as they are,
 * whatever the version. Not the caller's own account, nor the last active owner; an owner needs
 * the caller's own password (decision 4).
 */
export async function setUserActive(
  context: UsersContext,
  caller: Caller,
  userId: string,
  active: boolean,
  request: UserStatusRequest,
  now: number,
): Promise<Outcome<User>> {
  const { db } = context;
  const { workshopId } = caller;
  const status = active ? 'active' : 'deactivated';
  /** Whether ROW is as the change leaves them: any status but active counts as deactivated. */
  const done = (row: UserRow) => (row.status === 'active') === active;
  return outcomeOfAsync(async () => {
    const read = userRow(db, workshopId, userId) ?? refuse({ kind: 'not-found' });
    if (done(read)) return cardOf(context, caller, read, now);
    if (read.id === caller.user.id) refuse({ kind: 'own-account' });
    if (read.version !== request.version) refuse({ kind: 'conflict' });
    const ownerSetId = ownerSetOf(db, workshopId);
    const isOwner = (id: string) =>
      ownerSetId !== undefined && setIdsOf(db, workshopId, id).includes(ownerSetId);
    const confirmed = isOwner(read.id);
    if (confirmed) await confirm(context, caller, request.callerPassword, now);

    transaction(db, () => {
      checkCaller(context, caller, now, true);
      const row = userRow(db, workshopId, userId) ?? refuse({ kind: 'not-found' });
      if (done(row)) return;
      if (row.version !== request.version) refuse({ kind: 'conflict' });
      const owner = isOwner(row.id);
      if (!confirmed && owner) refuse({ kind: 'confirmation-required' });
      updateVersioned(
        db,
        users,
        { workshopId, id: row.id, version: row.version },
        { status, updatedAt: now },
      );
      if (!active) {
        endSessionsOf(db, workshopId, row.id, now);
        ormOf(db)
          .update(pairingCodes)
          .set({ expiresAt: now })
          .where(
            and(
              eq(pairingCodes.workshopId, workshopId),
              eq(pairingCodes.createdBy, row.id),
              isNull(pairingCodes.usedAt),
              gt(pairingCodes.expiresAt, now),
            ),
          )
          .run();
        if (owner && ownerSetId !== undefined) checkAnOwnerRemains(db, workshopId, ownerSetId);
      }
      recordAudit(db, {
        ...authorOf(caller, now),
        action: active ? 'user.reactivated' : 'user.deactivated',
        entityType: 'user',
        entityId: row.id,
        changes: { status: [row.status, status] },
      });
    });
    return cardNow(context, caller, userId, now);
  });
}

/**
 * Ends the session SESSION_ID of the user USER_ID (AUTH-007), and answers their card: its device
 * stays paired. One that is no longer live is left as it is.
 */
export function endUserSession(
  context: UsersContext,
  caller: Caller,
  userId: string,
  sessionId: string,
  now: number,
): Outcome<User> {
  const { db } = context;
  const { workshopId } = caller;
  return outcomeOf(() => {
    transaction(db, () => {
      checkCaller(context, caller, now, true);
      const row = userRow(db, workshopId, userId) ?? refuse({ kind: 'not-found' });
      const session =
        ormOf(db)
          .select()
          .from(sessions)
          .where(
            and(
              eq(sessions.workshopId, workshopId),
              eq(sessions.id, sessionId),
              eq(sessions.userId, row.id),
            ),
          )
          .get() ?? refuse({ kind: 'session-not-found' });
      if (!isLive(session, now, context.auth)) return;
      ormOf(db).update(sessions).set({ endedAt: now }).where(eq(sessions.id, session.id)).run();
      recordAudit(db, {
        ...authorOf(caller, now),
        action: 'auth.session_ended',
        entityType: 'session',
        entityId: session.id,
      });
    });
    return cardNow(context, caller, userId, now);
  });
}

/**
 * Changes CALLER's own password, once per Idempotency-Key KEY (change_password): the request
 * compared is the user's id alone, without either password, and only that id is kept. The key is
 * looked up first,
 * so that a retry of a change that went through answers the session as it is now; otherwise the
 * current password is checked against the one limit, and must still be the stored one inside the
 * transaction. The new one clears the temporary password, and every other session of the user
 * ends; this one goes on, and no device is unpaired. Not before the setup, whose finish is how the
 * owner a new server made chooses one.
 */
export async function changeOwnPassword(
  context: UsersContext,
  caller: Caller,
  key: string,
  request: { readonly currentPassword: string; readonly newPassword: string },
  now: number,
): Promise<Outcome<Session>> {
  const { db } = context;
  const { workshopId } = caller;
  return outcomeOfAsync(async () => {
    if (!isSetUp(db)) refuse({ kind: 'setup-required' });
    const posting = {
      workshopId,
      key,
      deviceId: caller.device.id,
      operation: 'change_password',
      // Whose password, and never the passwords: the same key from another user signed in on the
      // device is another request, IDEMPOTENCY_KEY_REUSED, and never a retry that changed nothing.
      request: { userId: caller.user.id },
      now,
    };
    if (postedResult(db, posting) !== undefined) return sessionOf(db, caller);
    const check = await context.ownPassword.check(db, caller, request.currentPassword, now);
    if (check.kind === 'limited')
      refuse({ kind: 'rate-limited', retryAfterMs: check.retryAfterMs });
    if (check.kind === 'wrong') refuse({ kind: 'wrong-password' });
    // As scrypt takes them: NFC.
    if (request.newPassword.normalize('NFC') === request.currentPassword.normalize('NFC')) {
      refuse({ kind: 'same-password' });
    }
    // scrypt runs before the transaction: nothing is awaited inside one (CLAUDE.md).
    const passwordHash = await hashPassword(request.newPassword);
    postOnce(db, posting, () => {
      const user = checkCaller(context, caller, now, false);
      // Changed while scrypt ran, as sign-in checks it: the current password is no longer it.
      if (user.passwordHash !== check.hash) refuse({ kind: 'wrong-password' });
      updateVersioned(
        db,
        users,
        { workshopId, id: user.id, version: user.version },
        { passwordHash, mustChangePassword: false, updatedAt: now },
      );
      endSessionsOf(db, workshopId, user.id, now, caller.session.id);
      recordAudit(db, {
        ...authorOf(caller, now),
        action: 'user.password_changed',
        entityType: 'user',
        entityId: user.id,
        ...(user.mustChangePassword && { changes: { mustChangePassword: [true, false] } }),
      });
      // Only the id: never anything a password could be guessed from.
      return { userId: user.id };
    });
    return sessionOf(db, { ...caller, mustChangePassword: false });
  });
}
