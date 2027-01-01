import { describe, expect, it } from 'vitest';
import { PAIRING_CODE_GROUPS } from '@motoservice/domain';
import { newCode } from './codes.ts';

const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{4}$/;

describe('newCode', () => {
  it('makes groups of four characters of Crockford base32', () => {
    const pairing = newCode(PAIRING_CODE_GROUPS).split('-');
    const longer = newCode(5).split('-');

    expect(pairing).toHaveLength(2);
    expect(longer).toHaveLength(5);
    for (const group of [...pairing, ...longer]) expect(group).toMatch(CROCKFORD);
  });

  it('uses every character of the alphabet, and never the same code twice', () => {
    const codes = Array.from({ length: 500 }, () => newCode(3));
    const characters = new Set(codes.join('').replace(/-/g, ''));

    expect(characters.size).toBe(32);
    expect(new Set(codes).size).toBe(codes.length);
  });
});
