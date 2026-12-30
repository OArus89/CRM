import { describe, expect, it } from 'vitest';
import { canonicalCode, formatCode, SETUP_CODE_GROUPS } from './codes.ts';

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

describe('formatCode', () => {
  it('groups the characters by four, the last group as far as they go', () => {
    expect(formatCode('7KQ4M2XD9H3B')).toBe('7KQ4-M2XD-9H3B');
    expect(formatCode('7KQ4M2')).toBe('7KQ4-M2');
    expect(formatCode('')).toBe('');
  });
});
