/**
 * The keys the server keeps beside the fields people search by: a client's name and phone, a
 * vehicle's make and model, VIN and registration number (docs/modules/clients.md, vehicles.md).
 * SQLite's `lower()` and `LIKE` fold only ASCII, so the server folds the text itself, the same way
 * for what it stores and for what a user types.
 */

/** Cyrillic small letter io, which Russian text often writes as ie. */
const SMALL_IO = '\u0451';
/** Cyrillic small letter ie. */
const SMALL_IE = '\u0435';

/**
 * The 12 Cyrillic capitals that look like Latin ones, which are also the letters of Russian
 * registration plates: A, VE, IE, KA, EM, EN, O, ER, ES, TE, U and HA.
 */
const CYRILLIC_LOOKALIKES =
  '\u0410\u0412\u0415\u041a\u041c\u041d\u041e\u0420\u0421\u0422\u0423\u0425';
/** The Latin capitals they look like, in the same order. */
const LATIN_LOOKALIKES = 'ABEKMHOPCTYX';

/** Format characters, such as a zero-width space, a soft hyphen or a direction mark: unseen. */
const INVISIBLE = /\p{Cf}/gu;

/**
 * Control characters, such as a tab or a line break, and the Unicode line and paragraph separators,
 * which part words.
 */
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/gu;

/**
 * TEXT as a one-line field keeps it: without the characters that show as nothing, with each
 * control character, such as a pasted tab or line break, as a space, and trimmed. The server keeps
 * names, phones, makes and models so, so that what is stored is what the user saw.
 */
export function singleLine(text: string): string {
  return text.replace(INVISIBLE, '').replace(CONTROL, ' ').trim();
}

/**
 * TEXT folded for search and order: without the characters that show as nothing, compatibility
 * characters made plain (NFKC), lowercased, io as ie, and every run of whitespace or control
 * characters one space, trimmed. So a name pasted with a zero-width space finds and matches the
 * same name typed by hand. The unseen characters go first, as singleLine takes them out: one
 * between a letter and its accent would otherwise keep NFKC from joining them, and the key of
 * TEXT would differ from the key of TEXT as stored.
 */
export function textKey(text: string): string {
  return text
    .replace(INVISIBLE, '')
    .replace(CONTROL, ' ')
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll(SMALL_IO, SMALL_IE)
    .replace(/\s+/gu, ' ')
    .trim();
}

/** The words of a search QUERY, folded as `textKey` folds them. */
export function searchWords(query: string): readonly string[] {
  return textKey(query)
    .split(' ')
    .filter((word) => word !== '');
}

/** A client's name, as `clients.name_key` keeps it. */
export function nameKey(name: string): string {
  return textKey(name);
}

/** A vehicle's make and model, as `vehicles.title_key` keeps them. */
export function titleKey(make: string | null, model: string | null): string {
  return textKey([make, model].filter((part) => part !== null).join(' '));
}

/**
 * A phone number's digits, as `clients.phone_key` keeps them, with Russian numbers in one form:
 * 11 digits starting with 7. Eleven digits starting with 8 get a 7 in place of the 8, and ten
 * digits get a 7 in front, so 8 (926) 123-45-67, +7 926 123 45 67 and 926 123-45-67 share a key.
 * Other numbers keep their digits. Null when PHONE has no digits, so that two such phones never
 * count as the same.
 */
export function phoneKey(phone: string): string | null {
  const digits = digitsOf(phone);
  if (digits === '') return null;
  if (digits.length === 11 && digits.startsWith('8')) return `7${digits.slice(1)}`;
  if (digits.length === 10) return `7${digits}`;
  return digits;
}

/** The fewest digits a query needs to search phone numbers. */
export const PHONE_QUERY_MIN_DIGITS = 3;

/**
 * What a phone search looks for in `phone_key`: the digits of QUERY as typed and, when they start
 * with 8, also with a 7 in place of the 8. So «8 926 123» finds +7 926 123-45-67. None when QUERY
 * has fewer than PHONE_QUERY_MIN_DIGITS digits, which is no phone search.
 */
export function phoneQueryKeys(query: string): readonly string[] {
  const digits = digitsOf(query);
  if (digits.length < PHONE_QUERY_MIN_DIGITS) return [];
  return digits.startsWith('8') ? [digits, `7${digits.slice(1)}`] : [digits];
}

/**
 * A VIN or frame number, as `vehicles.vin_key` keeps it: only its letters and digits, in capitals,
 * with the Cyrillic letters that look like Latin ones made Latin, since a VIN has only Latin
 * letters. Null when nothing is left.
 */
export function vinKey(vin: string): string | null {
  return lettersAndDigits(vin, CYRILLIC_LOOKALIKES, LATIN_LOOKALIKES);
}

/**
 * A registration number, as `vehicles.registration_key` keeps it: only its letters and digits, in
 * capitals, with the Latin letters that look like the 12 Cyrillic letters of Russian plates made
 * Cyrillic, so that a plate typed in either script matches. Null when nothing is left.
 */
export function registrationKey(registration: string): string | null {
  return lettersAndDigits(registration, LATIN_LOOKALIKES, CYRILLIC_LOOKALIKES);
}

/** The ASCII digits of TEXT, after NFKC has made any full-width ones plain. */
function digitsOf(text: string): string {
  return text.normalize('NFKC').replace(/\D/gu, '');
}

/** The letters and digits of TEXT in capitals, with each letter of FROM made the one of TO. */
function lettersAndDigits(text: string, from: string, to: string): string | null {
  const key = [...text.normalize('NFKC').toUpperCase()]
    .filter((char) => /[\p{L}\p{N}]/u.test(char))
    .map((char) => {
      const index = from.indexOf(char);
      return index === -1 ? char : (to[index] ?? char);
    })
    .join('');
  return key === '' ? null : key;
}
