/** A login as the server keeps and compares it: unique in a workshop whatever its case. */
export function normalizeLogin(login: string): string {
  return login.normalize('NFKC').trim().toLowerCase();
}

/** The most characters a login may have. */
export const LOGIN_MAX_LENGTH = 64;

/** The shortest password a new account may have (architecture §10), and the longest. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 1024;

/**
 * The longest password the server reads where it checks one rather than sets it: signing in, and
 * confirming with one's own. Never below PASSWORD_MAX_LENGTH, so that any password an account may
 * have still opens it, whatever the rule for new ones becomes.
 */
export const PASSWORD_READ_MAX_LENGTH = 1024;

/** The longest name of a workshop or a person. */
export const NAME_MAX_LENGTH = 120;

/**
 * What a user's status can be (AUTH-003): active, or deactivated, which keeps them from signing in
 * and keeps every record that names them. The database checks the same (users_status).
 */
export const USER_STATUSES = ['active', 'deactivated'] as const;

export type UserStatus = (typeof USER_STATUSES)[number];

/** The most permission sets one user may hold; each holds one at least (docs/modules/users.md). */
export const USER_PERMISSION_SETS_MAX = 10;

/**
 * The owner a new server makes at its first start (architecture §6, First run), who signs in with
 * this login and password and must then choose another password.
 */
export const DEFAULT_OWNER = { login: 'admin', password: 'admin' } as const;

/** The longest name of a device. */
export const DEVICE_NAME_MAX_LENGTH = 64;

/**
 * Letters of any script, each with the marks that follow it, digits, and `.`, `_`, `-` and `@`: no
 * spaces, and no look-alike punctuation.
 */
const LOGIN = /^(?:[\p{L}\p{N}._@-]\p{M}*)+$/u;

/**
 * Characters that show nothing, such as variation selectors: some of them are marks, and two
 * logins that differ only by them would look the same.
 */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/u;

/**
 * Whether LOGIN may name a new account, as normalizeLogin leaves it, of at most LOGIN_MAX_LENGTH
 * characters. Signing in takes any text, so that an account keeps working whatever this rule
 * becomes.
 */
export function isValidLogin(login: string): boolean {
  const normalized = normalizeLogin(login);
  return (
    [...normalized].length <= LOGIN_MAX_LENGTH &&
    LOGIN.test(normalized) &&
    !INVISIBLE.test(normalized)
  );
}
