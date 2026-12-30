import { randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Codes that people copy by hand, such as 7KQ4-M2XD-9H3B: groups of four characters of Crockford's
 * base32, each carrying five random bits. Its alphabet leaves out I, L, O and U, and a code is read
 * whatever its case and hyphens, with I and L taken for 1 and O for 0, as people mix them up.
 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** The setup code's groups: 60 random bits (architecture §6, First run). */
export const SETUP_CODE_GROUPS = 3;

/** The recovery code's groups: 100 random bits (architecture §10). */
export const RECOVERY_CODE_GROUPS = 5;

/** A new code of GROUPS groups. */
export function newCode(groups: number): string {
  // The low five bits of each random byte: every character equally likely.
  const characters = [...randomBytes(groups * 4)].map((byte) => ALPHABET.charAt(byte & 31));
  return Array.from({ length: groups }, (_, group) =>
    characters.slice(group * 4, group * 4 + 4).join(''),
  ).join('-');
}

/**
 * TYPED as a code of GROUPS groups in its canonical form, with no hyphens, such as 7KQ4M2XD9H3B,
 * or undefined when it is none.
 */
export function canonicalCode(typed: string, groups: number): string | undefined {
  const canonical = typed
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
  if (canonical.length !== groups * 4) return undefined;
  return [...canonical].every((character) => ALPHABET.includes(character)) ? canonical : undefined;
}

/** Whether TYPED is CODE, a code of GROUPS groups, as a person may type it; in constant time. */
export function codeMatches(typed: string, code: string, groups: number): boolean {
  const expected = canonicalCode(code, groups);
  const actual = canonicalCode(typed, groups);
  if (expected === undefined || actual === undefined) return false;
  // Both are GROUPS * 4 ASCII characters, so the buffers are the same length.
  return timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

/** A new setup code, such as 7KQ4-M2XD-9H3B. */
export function newSetupCode(): string {
  return newCode(SETUP_CODE_GROUPS);
}

/** Whether TEXT is a setup code as newSetupCode writes it. */
export function isSetupCode(text: string): boolean {
  return /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){2}$/.test(text);
}
