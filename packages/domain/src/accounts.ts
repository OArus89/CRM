/** A login as the server keeps and compares it: unique in a workshop whatever its case. */
export function normalizeLogin(login: string): string {
  return login.normalize('NFKC').trim().toLowerCase();
}

/** The most characters a login may have. */
export const LOGIN_MAX_LENGTH = 64;

/**
 * Letters of any script with their marks, digits, and `.`, `_`, `-` and `@`: no spaces, no
 * invisible or look-alike punctuation.
 */
const LOGIN = new RegExp(`^[\\p{L}\\p{M}\\p{N}._@-]{1,${LOGIN_MAX_LENGTH}}$`, 'u');

/**
 * Whether LOGIN may name a new account, as normalizeLogin leaves it. Signing in takes any text, so
 * that an account keeps working whatever this rule becomes.
 */
export function isValidLogin(login: string): boolean {
  return LOGIN.test(normalizeLogin(login));
}
