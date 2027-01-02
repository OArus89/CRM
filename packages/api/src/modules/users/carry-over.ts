import type { RestoreCarryOver } from '@motoservice/contracts';
import { recordAudit, type Sqlite } from '@motoservice/db';
import { isPasswordHash } from '../../platform/auth/secrets.ts';

/**
 * The staff's accounts as a database holds them: what a restore, or going back by hand, carries
 * over from the database it replaces into the one it puts in place (docs/modules/users.md, Restores
 * and going back). Read from a database of any version since the accounts came (migration 0002),
 * such as a backup's before its migrations run, or a newer version's after going back.
 */
export interface Accounts {
  /** The workshop, the oldest should there be more: as the finish takes it. */
  readonly workshopId: string;
  readonly users: readonly Account[];
  /** The workshop's permission sets, presets included. */
  readonly sets: readonly AccountSet[];
}

export interface Account {
  readonly id: string;
  readonly login: string;
  readonly passwordHash: string;
  readonly mustChangePassword: boolean;
  /** Any status but active takes access away, one a newer version added too. */
  readonly active: boolean;
  readonly setIds: readonly string[];
}

export interface AccountSet {
  readonly id: string;
  /** The preset it is, or null for a set the workshop made. */
  readonly preset: string | null;
  /** The codes a set the workshop made lists, as stored; none for a preset. */
  readonly permissions: readonly string[];
}

/**
 * What the carry-over did with the staff's accounts, as the latest-restore notice says it
 * (RESTORE_CARRY_OVERS in the contracts):
 * - `carried-over`: the passwords, logins and sets of the database replaced carried over;
 * - `not-carried-over`: nothing did, as that database couldn't be read, as in safe mode, or was
 *   another workshop's: the backup's stand;
 * - `owners-kept`: they carried over, but the restored data's owners stayed active, with the owner
 *   preset, since the workshop would otherwise have had no owner left.
 */
export type CarryOverOutcome = RestoreCarryOver;

/** The database's accounts (Accounts); null when it holds no workshop. */
export function accountsOf(db: Sqlite): Accounts | null {
  const workshop = db
    .prepare<[], { id: string }>('SELECT id FROM workshops ORDER BY created_at, id LIMIT 1')
    .get();
  if (workshop === undefined) return null;
  const workshopId = workshop.id;
  const tables = new Set(
    db
      .prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map(({ name }) => name),
  );
  if (!tables.has('users')) return { workshopId, users: [], sets: [] };
  const columns = new Set(
    db
      .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('users')")
      .all()
      .map(({ name }) => name),
  );
  const held = new Map<string, string[]>();
  for (const row of db
    .prepare<[string], { userId: string; setId: string }>(
      'SELECT user_id AS userId, permission_set_id AS setId FROM user_permission_sets WHERE workshop_id = ?',
    )
    .all(workshopId)) {
    held.set(row.userId, [...(held.get(row.userId) ?? []), row.setId]);
  }
  const users = db
    .prepare<
      [string],
      { id: string; login: string; passwordHash: string; status: string; mustChange: number }
    >(
      `SELECT id, login, password_hash AS passwordHash, status,
         ${columns.has('must_change_password') ? 'must_change_password' : '0'} AS mustChange
       FROM users WHERE workshop_id = ?`,
    )
    .all(workshopId)
    .map((row): Account => ({
      id: row.id,
      login: row.login,
      passwordHash: row.passwordHash,
      mustChangePassword: row.mustChange !== 0,
      active: row.status === 'active',
      setIds: held.get(row.id) ?? [],
    }));
  const codes = new Map<string, string[]>();
  for (const row of db
    .prepare<[string], { setId: string; permission: string }>(
      'SELECT permission_set_id AS setId, permission FROM permission_set_permissions WHERE workshop_id = ?',
    )
    .all(workshopId)) {
    codes.set(row.setId, [...(codes.get(row.setId) ?? []), row.permission]);
  }
  const sets = db
    .prepare<[string], { id: string; preset: string | null }>(
      'SELECT id, preset FROM permission_sets WHERE workshop_id = ?',
    )
    .all(workshopId)
    .map((row): AccountSet => ({ ...row, permissions: codes.get(row.id) ?? [] }));
  return { workshopId, users, sets };
}

/** What the database replaced passes on, as planCarryOver takes it. */
export interface Replaced {
  /** Its accounts; null when it couldn't be read. */
  readonly accounts: Accounts | null;
  /** The users deactivated in it, whichever its workshop. */
  readonly deactivatedUsers: readonly string[];
}

/** A user of the restored data, as the carry-over leaves them. */
export interface PlannedUser {
  /** As the restored data has them. */
  readonly before: Account;
  readonly active: boolean;
  readonly setIds: readonly string[];
  readonly login: string;
  readonly passwordHash: string;
  readonly mustChangePassword: boolean;
  /** The user who asked for the restore, who keeps their access. */
  readonly requester: boolean;
  /** One of the restored data's owners, kept active with the owner preset (decision 5). */
  readonly ownerKept: boolean;
}

/** A set the workshop made, as the carry-over leaves its codes. */
export interface PlannedSet {
  readonly id: string;
  readonly before: readonly string[];
  readonly after: readonly string[];
}

/** What the carry-over does to the restored data's accounts, and what the notice says of it. */
export interface CarryOverPlan {
  /** Every user of the restored data. */
  readonly users: readonly PlannedUser[];
  /** The sets whose codes it changes. */
  readonly sets: readonly PlannedSet[];
  readonly outcome: CarryOverOutcome;
  /**
   * Whether what carries over leaves an active user with the owner preset by itself, before the
   * restored data's owners are kept (decision 5): a restore asked for is refused when it doesn't.
   */
  readonly ownerRemains: boolean;
}

/**
 * What putting the database whose accounts are RESTORED in place of the one REPLACED passes on
 * does to those accounts (docs/modules/users.md, Restores and going back). For each user both
 * know, in the same workshop: the password hash and must_change_password of the database replaced,
 * when well formed; its login; and of their sets, only those they still hold there. A set the
 * workshop made keeps only the codes it still has there. Nothing is ever gained, but by the user
 * REQUESTER_ID who asked for the restore, who keeps, as they are in the database replaced, their
 * status and, of their sets, those the restored data has. The users deactivated there are
 * deactivated, whichever the workshop. Should no active user with the owner preset be left, the
 * restored data's active owners stay so, with the preset (decision 5).
 */
export function planCarryOver(
  restored: Accounts,
  replaced: Replaced,
  requesterId: string | null,
): CarryOverPlan {
  const accounts =
    replaced.accounts?.workshopId === restored.workshopId ? replaced.accounts : undefined;
  const theirs = new Map(accounts?.users.map((user) => [user.id, user]));
  const deactivated = new Set(replaced.deactivatedUsers);
  const restoredSets = new Set(restored.sets.map((set) => set.id));
  const users = restored.users.map((user): PlannedUser => {
    const there = theirs.get(user.id);
    const requester = there !== undefined && user.id === requesterId;
    const password =
      there !== undefined && isPasswordHash(there.passwordHash)
        ? { passwordHash: there.passwordHash, mustChangePassword: there.mustChangePassword }
        : { passwordHash: user.passwordHash, mustChangePassword: user.mustChangePassword };
    return {
      before: user,
      active: requester ? there.active : user.active && !deactivated.has(user.id),
      setIds: requester
        ? there.setIds.filter((id) => restoredSets.has(id))
        : there === undefined
          ? user.setIds
          : user.setIds.filter((id) => there.setIds.includes(id)),
      login: there?.login ?? user.login,
      ...password,
      requester,
      ownerKept: false,
    };
  });
  const theirSets = new Map(accounts?.sets.map((set) => [set.id, set]));
  const sets = restored.sets.flatMap((set): PlannedSet[] => {
    const there = theirSets.get(set.id);
    if (set.preset !== null || there === undefined || there.preset !== null) return [];
    const after = set.permissions.filter((code) => there.permissions.includes(code));
    return after.length === set.permissions.length
      ? []
      : [{ id: set.id, before: set.permissions, after }];
  });
  const outcome = accounts === undefined ? 'not-carried-over' : 'carried-over';

  const ownerSet = restored.sets.find((set) => set.preset === 'owner')?.id;
  if (ownerSet === undefined) return { users, sets, outcome, ownerRemains: false };
  const isOwner = (user: { readonly active: boolean; readonly setIds: readonly string[] }) =>
    user.active && user.setIds.includes(ownerSet);
  if (users.some(isOwner)) return { users, sets, outcome, ownerRemains: true };
  // Data with no owner of its own has none to keep.
  if (!users.some((user) => isOwner(user.before))) {
    return { users, sets, outcome, ownerRemains: false };
  }
  return {
    users: users.map((user) =>
      isOwner(user.before)
        ? {
            ...user,
            active: true,
            setIds: user.setIds.includes(ownerSet) ? user.setIds : [...user.setIds, ownerSet],
            ownerKept: true,
          }
        : user,
    ),
    sets,
    outcome: 'owners-kept',
    ownerRemains: false,
  };
}

/** Who a change of the carry-over is recorded for, and when: the server's own work. */
interface Applied {
  readonly workshopId: string;
  readonly at: number;
  /** Who asked, as the audit log records a deactivation (resetAccess). */
  readonly actor: { readonly actorId?: string | undefined; readonly deviceId?: string | undefined };
}

/**
 * Writes PLAN into DB, the restored data, with an audit entry for each change, in the finish's
 * transaction. A deactivation is recorded as the finish records any, for whoever asked; what the
 * carry-over brings from the database replaced has no author (Audit). Each user and set it
 * changes gets a new version. Logins go in two passes, through a placeholder no login can be, so
 * that two users who swapped theirs never collide; one that another user of the restored data
 * keeps stays as it was.
 */
export function applyCarryOver(db: Sqlite, plan: CarryOverPlan, applied: Applied): void {
  const { workshopId, at } = applied;
  const entry = { workshopId, at };
  const renamed = loginsToChange(plan.users);
  const setLogin = db.prepare('UPDATE users SET login = ? WHERE workshop_id = ? AND id = ?');
  for (const id of renamed.keys()) setLogin.run(`#${id}`, workshopId, id);
  for (const [id, login] of renamed) setLogin.run(login, workshopId, id);
  const loginChanged = new Set(renamed.keys());

  const removeSets = db.prepare(
    'DELETE FROM user_permission_sets WHERE workshop_id = ? AND user_id = ?',
  );
  const addSet = db.prepare(
    'INSERT INTO user_permission_sets (workshop_id, user_id, permission_set_id) VALUES (?, ?, ?)',
  );
  const update = db.prepare(
    `UPDATE users SET status = ?, password_hash = ?, must_change_password = ?,
       version = version + 1, updated_at = ?
     WHERE workshop_id = ? AND id = ?`,
  );
  for (const user of plan.users) {
    const { before } = user;
    const statusChanged = user.active !== before.active;
    const setsChanged = !sameIds(user.setIds, before.setIds);
    const passwordChanged =
      user.passwordHash !== before.passwordHash ||
      user.mustChangePassword !== before.mustChangePassword;
    if (
      !statusChanged &&
      !setsChanged &&
      !passwordChanged &&
      !loginChanged.has(before.id) &&
      !user.ownerKept
    ) {
      continue;
    }
    const status = user.active ? 'active' : 'deactivated';
    const statusBefore = before.active ? 'active' : 'deactivated';
    update.run(
      status,
      user.passwordHash,
      user.mustChangePassword ? 1 : 0,
      at,
      workshopId,
      before.id,
    );
    if (setsChanged) {
      removeSets.run(workshopId, before.id);
      for (const setId of user.setIds) addSet.run(workshopId, before.id, setId);
    }
    const about = { entityType: 'user', entityId: before.id };
    const sets = { permissionSets: [sorted(before.setIds), sorted(user.setIds)] } as const;
    if (user.requester) {
      if (statusChanged || setsChanged) {
        recordAudit(db, {
          ...entry,
          ...about,
          action: 'user.carried_over',
          changes: {
            ...(statusChanged && { status: [statusBefore, status] }),
            ...(setsChanged && sets),
          },
        });
      }
    } else {
      if (statusChanged) {
        recordAudit(db, {
          ...entry,
          ...applied.actor,
          ...about,
          action: user.active ? 'user.reactivated' : 'user.deactivated',
          changes: { status: [statusBefore, status] },
        });
      }
      if (setsChanged) {
        recordAudit(db, {
          ...entry,
          ...about,
          action: 'user.permission_sets_changed',
          changes: sets,
        });
      }
    }
    if (passwordChanged) {
      recordAudit(db, {
        ...entry,
        ...about,
        action: 'user.password_carried_over',
        changes: { mustChangePassword: [before.mustChangePassword, user.mustChangePassword] },
      });
    }
    if (loginChanged.has(before.id)) {
      // By name only: no login goes into the log.
      recordAudit(db, {
        ...entry,
        ...about,
        action: 'user.updated',
        changes: { login: [null, null] },
      });
    }
    if (user.ownerKept) recordAudit(db, { ...entry, ...about, action: 'user.owner_kept' });
  }

  const removeCode = db.prepare(
    'DELETE FROM permission_set_permissions WHERE workshop_id = ? AND permission_set_id = ? AND permission = ?',
  );
  const touchSet = db.prepare(
    'UPDATE permission_sets SET version = version + 1, updated_at = ? WHERE workshop_id = ? AND id = ?',
  );
  for (const set of plan.sets) {
    for (const code of set.before) {
      if (!set.after.includes(code)) removeCode.run(workshopId, set.id, code);
    }
    touchSet.run(at, workshopId, set.id);
    recordAudit(db, {
      ...entry,
      entityType: 'permission_set',
      entityId: set.id,
      action: 'permission_set.updated',
      changes: { permissions: [sorted(set.before), sorted(set.after)] },
    });
  }
}

/**
 * The logins the carry-over gives USERS, by their ids: each that differs from the restored data's,
 * unless a user whose login stays has it, or another user is given it too. One left out keeps its
 * login, which another may then need: so it goes on until none is left out.
 */
function loginsToChange(users: readonly PlannedUser[]): Map<string, string> {
  let changing = new Map(
    users.filter((user) => user.login !== user.before.login).map((u) => [u.before.id, u.login]),
  );
  for (;;) {
    const staying = new Set(
      users.filter((user) => !changing.has(user.before.id)).map((user) => user.before.login),
    );
    const given = new Set<string>();
    const next = new Map<string, string>();
    for (const [id, login] of changing) {
      if (staying.has(login) || given.has(login)) continue;
      given.add(login);
      next.set(id, login);
    }
    if (next.size === changing.size) return next;
    changing = next;
  }
}

function sorted(ids: readonly string[]): string[] {
  return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}
