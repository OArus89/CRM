import { describe, expect, it } from 'vitest';
import {
  isValidLogin,
  LOGIN_MAX_LENGTH,
  normalizeLogin,
  PASSWORD_MAX_LENGTH,
  PASSWORD_READ_MAX_LENGTH,
} from './accounts.ts';

// A Cyrillic login, as staff of a Russian workshop may choose: "Ivan" and "ivan".
const IVAN = '\u0418\u0432\u0430\u043d';
const ivan = '\u0438\u0432\u0430\u043d';

describe('normalizeLogin', () => {
  it('trims and lowercases, in any script', () => {
    expect(normalizeLogin('  Ivan.Petrov ')).toBe('ivan.petrov');
    expect(normalizeLogin(IVAN)).toBe(ivan);
  });

  it('folds compatibility forms, such as full-width letters', () => {
    expect(normalizeLogin('\uff29\uff56\uff41\uff4e')).toBe('ivan');
  });
});

describe('isValidLogin', () => {
  it('takes letters of any script, digits and . _ - @', () => {
    for (const login of ['owner', 'Ivan.Petrov', 'i_petrov-2', 'ivan@example.test', IVAN, '42']) {
      expect(isValidLogin(login), login).toBe(true);
    }
  });

  it('judges the login as it is kept, so surrounding spaces do no harm', () => {
    expect(isValidLogin('  owner  ')).toBe(true);
  });

  it('refuses an empty login, spaces, invisible characters and other punctuation', () => {
    for (const login of [
      '',
      '   ',
      'ivan petrov',
      'ivan\u200bpetrov',
      'ivan\npetrov',
      'ivan/petrov',
      "ivan'petrov",
      'ivan<b>',
    ]) {
      expect(isValidLogin(login), JSON.stringify(login)).toBe(false);
    }
  });

  it('takes a mark after a letter, but no mark on its own and nothing that shows nothing', () => {
    // q with an acute accent, which has no single character to compose into.
    expect(isValidLogin('q\u0301uinn')).toBe(true);
    for (const login of ['\u0301ivan', 'ivan\ufe0f', 'iv\u034fan', 'ivan\u180b']) {
      expect(isValidLogin(login), JSON.stringify(login)).toBe(false);
    }
  });

  it(`takes up to ${LOGIN_MAX_LENGTH} characters, counting each letter once`, () => {
    expect(isValidLogin('a'.repeat(LOGIN_MAX_LENGTH))).toBe(true);
    expect(isValidLogin('a'.repeat(LOGIN_MAX_LENGTH + 1))).toBe(false);
    expect(isValidLogin(ivan.repeat(LOGIN_MAX_LENGTH / 4))).toBe(true);
  });
});

describe('PASSWORD_READ_MAX_LENGTH', () => {
  it('reads any password an account may have, so never falls below the longest a new one may be', () => {
    expect(PASSWORD_READ_MAX_LENGTH).toBeGreaterThanOrEqual(PASSWORD_MAX_LENGTH);
  });
});
