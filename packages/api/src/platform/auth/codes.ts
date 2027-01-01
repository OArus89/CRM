// Making the codes people copy, such as a pairing code; what a code is lives in packages/domain.
import { CODE_ALPHABET, formatCode } from '@motoservice/domain';
import { randomBytes } from 'node:crypto';

/** A new code of GROUPS groups. */
export function newCode(groups: number): string {
  // The low five bits of each random byte: every character equally likely.
  return formatCode(
    [...randomBytes(groups * 4)].map((byte) => CODE_ALPHABET.charAt(byte & 31)).join(''),
  );
}
