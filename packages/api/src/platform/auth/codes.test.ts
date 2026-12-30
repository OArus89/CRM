import { describe, expect, it } from 'vitest';
import {
  canonicalCode,
  codeMatches,
  newCode,
  RECOVERY_CODE_GROUPS,
  SETUP_CODE_GROUPS,
} from './codes.ts';

const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{4}$/;

describe('newCode', () => {
  it('makes groups of four characters of Crockford base32', () => {
    const setup = newCode(SETUP_CODE_GROUPS).split('-');
    const recovery = newCode(RECOVERY_CODE_GROUPS).split('-');

    expect(setup).toHaveLength(3);
    expect(recovery).toHaveLength(5);
    for (const group of [...setup, ...recovery]) expect(group).toMatch(CROCKFORD);
  });

  it('uses every character of the alphabet, and never the same code twice', () => {
    const codes = Array.from({ length: 500 }, () => newCode(SETUP_CODE_GROUPS));
    const characters = new Set(codes.join('').replace(/-/g, ''));

    expect(characters.size).toBe(32);
    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe('canonicalCode', () => {
  it('reads a code whatever its case, hyphens and spaces', () => {
    for (const typed of ['7KQ4-M2XD-9H3B', '7kq4-m2xd-9h3b', '7KQ4M2XD9H3B', ' 7KQ4 M2XD 9H3B ']) {
      expect(canonicalCode(typed, SETUP_CODE_GROUPS), typed).toBe('7KQ4M2XD9H3B');
    }
  });

  it('takes I and L for 1, and O for 0', () => {
    expect(canonicalCode('OIL0-oil0-1234', SETUP_CODE_GROUPS)).toBe('011001101234');
  });

  it('refuses a code of another length, or with a character outside the alphabet', () => {
    for (const typed of ['', '7KQ4-M2XD', '7KQ4-M2XD-9H3B-0', '7KQ4-M2XD-9H3U', '7KQ4-M2XD-9H3!']) {
      expect(canonicalCode(typed, SETUP_CODE_GROUPS), typed).toBeUndefined();
    }
  });
});

describe('codeMatches', () => {
  const code = '7KQ4-M2XD-9H3B';

  it('matches the code as a person may type it', () => {
    expect(codeMatches(code, code, SETUP_CODE_GROUPS)).toBe(true);
    expect(codeMatches('7kq4m2xd9h3b', code, SETUP_CODE_GROUPS)).toBe(true);
  });

  it('refuses another code, and what is not a code', () => {
    for (const typed of ['7KQ4-M2XD-9H3C', '0000-0000-0000', '7KQ4-M2XD', 'nothing at all']) {
      expect(codeMatches(typed, code, SETUP_CODE_GROUPS), typed).toBe(false);
    }
  });
});
