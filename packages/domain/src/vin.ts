import { vinKey } from './search-keys.ts';

/**
 * The VIN check (docs/modules/vehicles.md, VIN check; architecture §14): what a form warns about
 * the VIN or frame number typed into it. A VIN is 17 characters (ISO 3779); any other length is a
 * frame number, which has no check. Both warnings are only warnings, never a refusal: the check
 * digit is mandatory only for North American VINs, and the owner decides what a vehicle needs.
 */

/** How many letters and digits a VIN has. */
export const VIN_LENGTH = 17;

/** The letters a VIN never has, since they look like 1 and 0. */
const FORBIDDEN_LETTERS = /[IOQ]/;

/** What each character counts for in the check digit's sum (49 CFR 565.15). */
const VALUES: ReadonlyMap<string, number> = new Map([
  ...[...'0123456789'].map((digit, value) => [digit, value] as const),
  ...[...'ABCDEFGH'].map((letter, index) => [letter, index + 1] as const),
  ...[...'JKLMN'].map((letter, index) => [letter, index + 1] as const),
  ['P', 7],
  ['R', 9],
  ...[...'STUVWXYZ'].map((letter, index) => [letter, index + 2] as const),
]);

/** The weight of each position in the sum. The check digit's own, the 9th, weighs nothing. */
const WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2] as const;

/** Where the check digit is: the 9th character. */
const CHECK_DIGIT_INDEX = 8;

/**
 * What a form warns about a VIN: a letter no VIN has (I, O or Q), or a check digit that doesn't
 * match the rest, which is normal outside North America.
 */
export type VinWarning = 'forbidden_letters' | 'check_digit';

/**
 * The check digit that the 17 characters of KEY, a VIN as `vinKey` keeps it, call for: a digit,
 * or X for 10. Undefined when KEY isn't 17 characters, or has one that counts for nothing in the
 * sum, such as I, O, Q or a Cyrillic letter.
 */
export function vinCheckDigit(key: string): string | undefined {
  const characters = [...key];
  if (characters.length !== VIN_LENGTH) return undefined;
  let sum = 0;
  for (const [index, character] of characters.entries()) {
    const value = VALUES.get(character);
    if (value === undefined) return undefined;
    sum += value * (WEIGHTS[index] ?? 0);
  }
  const remainder = sum % 11;
  return remainder === 10 ? 'X' : String(remainder);
}

/**
 * What the form warns about VIN, as typed: null for a frame number, which is any length but 17,
 * and for a VIN with nothing wrong. Its letters and digits are counted as `vinKey` keeps them, so
 * that spaces typed inside it, or lowercase letters, skip nothing.
 */
export function vinWarning(vin: string): VinWarning | null {
  const key = vinKey(vin);
  if (key === null) return null;
  const characters = [...key];
  if (characters.length !== VIN_LENGTH) return null;
  if (FORBIDDEN_LETTERS.test(key)) return 'forbidden_letters';
  return characters[CHECK_DIGIT_INDEX] === vinCheckDigit(key) ? null : 'check_digit';
}
