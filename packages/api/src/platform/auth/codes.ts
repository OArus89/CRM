// Making and comparing the codes people copy by hand; what a code is lives in packages/domain.
import {
  canonicalCode,
  CODE_ALPHABET,
  formatCode,
  SETUP_CODE_GROUPS,
} from '@motoservice/domain';
import { randomBytes, timingSafeEqual } from 'node:crypto';

/** A new code of GROUPS groups. */
export function newCode(groups: number): string {
  // The low five bits of each random byte: every character equally likely.
  return formatCode(
    [...randomBytes(groups * 4)].map((byte) => CODE_ALPHABET.charAt(byte & 31)).join(''),
  );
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
