import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';

/** A new device credential or session token: 256 random bits, as base64url. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * What the database keeps of a token: its SHA-256. A token has 256 random bits, so a fast hash is
 * enough; a password, which a person chose, gets scrypt instead.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * scrypt with N = 2^15 takes 32 MiB and a few dozen milliseconds: slow for whoever tries
 * passwords against a stolen database, quick enough for a sign-in.
 */
const SCRYPT = { N: 2 ** 15, r: 8, p: 1 } as const;
const KEY_LENGTH = 32;
const SALT_LENGTH = 16;

function scrypt(password: string, salt: Buffer, options: ScryptOptions): Promise<Buffer> {
  const { N = SCRYPT.N, r = SCRYPT.r } = options;
  // Node refuses more memory than maxmem, 32 MiB by default, which is just what N = 2^15 needs.
  const maxmem = 256 * N * r;
  return new Promise((resolve, reject) => {
    scryptCallback(
      password.normalize('NFC'),
      salt,
      KEY_LENGTH,
      { ...options, maxmem },
      (error, key) => {
        if (error === null) resolve(key);
        else reject(error);
      },
    );
  });
}

/**
 * The hash of a password, as `scrypt$N$r$p$salt$key` with base64url salt and key: it names its
 * parameters, so that stronger ones can come later without a migration.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const key = await scrypt(password, salt, SCRYPT);
  return [
    'scrypt',
    SCRYPT.N,
    SCRYPT.r,
    SCRYPT.p,
    salt.toString('base64url'),
    key.toString('base64url'),
  ].join('$');
}

/** A hash as hashPassword writes it: scrypt, its three parameters, and base64url salt and key. */
const PASSWORD_HASH = /^scrypt\$[1-9]\d*\$[1-9]\d*\$[1-9]\d*\$[\w-]+\$[\w-]+$/;

/**
 * Whether STORED is a well-formed hash from hashPassword, `scrypt$N$r$p$salt$key`: one that a
 * restore may carry over (docs/modules/users.md, Restores and going back).
 */
export function isPasswordHash(stored: string): boolean {
  return PASSWORD_HASH.test(stored);
}

/** Whether PASSWORD matches STORED, a hash from hashPassword; it compares in constant time. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, key] = stored.split('$');
  if (scheme !== 'scrypt' || salt === undefined || key === undefined) return false;
  const expected = Buffer.from(key, 'base64url');
  const actual = await scrypt(password, Buffer.from(salt, 'base64url'), {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
