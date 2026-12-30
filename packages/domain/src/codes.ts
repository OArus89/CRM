/**
 * Codes that people copy by hand, such as 7KQ4-M2XD-9H3B: groups of four characters of Crockford's
 * base32, each carrying five random bits. Its alphabet leaves out I, L, O and U, and a code is read
 * whatever its case and hyphens, with I and L taken for 1 and O for 0, as people mix them up.
 */
export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** The setup code's groups: 60 random bits (architecture §6, First run). */
export const SETUP_CODE_GROUPS = 3;

/** The recovery code's groups: 100 random bits (architecture §10). */
export const RECOVERY_CODE_GROUPS = 5;

/**
 * A pairing code (architecture §7.3, §7.4), such as 7KQ4-M2XD: 40 random bits, typed on a PC or
 * carried in a phone's QR code. It lives 10 minutes, works once, and wrong ones are throttled.
 */
export const PAIRING_CODE_GROUPS = 2;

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
  return [...canonical].every((character) => CODE_ALPHABET.includes(character))
    ? canonical
    : undefined;
}

/** CHARACTERS of a code in its groups of four, joined by hyphens: 7KQ4M2XD9H3B as 7KQ4-M2XD-9H3B. */
export function formatCode(characters: string): string {
  return (characters.match(/.{1,4}/g) ?? []).join('-');
}
