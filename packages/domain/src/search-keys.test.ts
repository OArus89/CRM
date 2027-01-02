import { describe, expect, it } from 'vitest';
import {
  nameKey,
  phoneKey,
  phoneQueryKeys,
  registrationKey,
  searchWords,
  titleKey,
  vinKey,
} from './search-keys.ts';

// Cyrillic text, escaped: code holds no Cyrillic (CLAUDE.md, Language rules).
/** "Pyotr Ivanov", with the capital and small io. */
const PYOTR_IVANOV = '\u041f\u0451\u0442\u0440 \u0418\u0432\u0430\u043d\u043e\u0432';
/** "pyotr ivanov", as the key keeps it: lowercase, io as ie. */
const PYOTR_IVANOV_KEY = '\u043f\u0435\u0442\u0440 \u0438\u0432\u0430\u043d\u043e\u0432';
/** The make "Ural", and its key. */
const URAL = '\u0423\u0440\u0430\u043b';
const URAL_KEY = '\u0443\u0440\u0430\u043b';
/** The plate "1234 AV 77" in Cyrillic capitals, and its key. */
const PLATE = '1234 \u0410\u0412 77';
const PLATE_KEY = '1234\u0410\u041277';
/** The Cyrillic capitals A, VE, IE, KA, EM, EN, O, ER, ES, TE, U and HA. */
const CYRILLIC_LOOKALIKES =
  '\u0410\u0412\u0415\u041a\u041c\u041d\u041e\u0420\u0421\u0422\u0423\u0425';
/** The Cyrillic capital DE, which looks like no Latin letter. */
const DE = '\u0414';

describe('nameKey', () => {
  it('folds case and io, and collapses whitespace', () => {
    expect(nameKey(PYOTR_IVANOV)).toBe(PYOTR_IVANOV_KEY);
    expect(nameKey(`  ${PYOTR_IVANOV.replace(' ', '\t\n ')} `)).toBe(PYOTR_IVANOV_KEY);
  });

  it('makes compatibility characters plain', () => {
    // Full-width Latin letters, as some input methods type them.
    expect(nameKey('\uff2d\uff4f\uff54\uff4f')).toBe('moto');
  });
});

describe('searchWords', () => {
  it('splits a query into words folded as the keys are', () => {
    expect(searchWords(`  ${PYOTR_IVANOV.toUpperCase()}  `)).toEqual(PYOTR_IVANOV_KEY.split(' '));
    expect(searchWords('   ')).toEqual([]);
  });
});

describe('titleKey', () => {
  it('joins the make and the model, folded', () => {
    expect(titleKey('Honda', 'CB500X')).toBe('honda cb500x');
    expect(titleKey(URAL, null)).toBe(URAL_KEY);
    expect(titleKey(null, null)).toBe('');
  });

  it('puts every spelling of a make together', () => {
    expect(
      new Set([titleKey('honda', null), titleKey('Honda', null), titleKey('HONDA', null)]),
    ).toEqual(new Set(['honda']));
  });
});

describe('phoneKey', () => {
  it('writes a Russian number in one form, however it was typed', () => {
    for (const phone of ['8 (926) 123-45-67', '+7 926 123 45 67', '926 123-45-67', '79261234567']) {
      expect(phoneKey(phone), phone).toBe('79261234567');
    }
  });

  it('keeps the digits of other numbers as they are', () => {
    expect(phoneKey('+375 29 123-45-67')).toBe('375291234567');
    expect(phoneKey('112')).toBe('112');
  });

  it('is null for a phone without digits, so two such phones never match', () => {
    expect(phoneKey('')).toBeNull();
    expect(phoneKey('ask at the desk')).toBeNull();
  });
});

describe('phoneQueryKeys', () => {
  it('looks for the digits as typed, and for 8 as 7', () => {
    expect(phoneQueryKeys('926123')).toEqual(['926123']);
    expect(phoneQueryKeys('8 926 123')).toEqual(['8926123', '7926123']);
    expect(phoneQueryKeys('+7 926 123')).toEqual(['7926123']);
  });

  it('finds the number a client was saved with', () => {
    const saved = phoneKey('+7 926 123-45-67') ?? '';
    for (const query of ['926123', '8 926 123', '+7 926 123', '926 123-45-67']) {
      expect(
        phoneQueryKeys(query).some((digits) => saved.includes(digits)),
        query,
      ).toBe(true);
    }
  });

  it('is no phone search with fewer than three digits', () => {
    expect(phoneQueryKeys('12')).toEqual([]);
    expect(phoneQueryKeys(PYOTR_IVANOV)).toEqual([]);
  });
});

describe('vinKey', () => {
  it('keeps only letters and digits, in capitals', () => {
    expect(vinKey('jh2 pc40a0-xm000001')).toBe('JH2PC40A0XM000001');
  });

  it('makes Cyrillic look-alikes Latin, and leaves other letters alone', () => {
    expect(vinKey(CYRILLIC_LOOKALIKES)).toBe('ABEKMHOPCTYX');
    expect(vinKey(CYRILLIC_LOOKALIKES.toLowerCase())).toBe('ABEKMHOPCTYX');
    expect(vinKey(DE)).toBe(DE);
  });

  it('is null when nothing is left', () => {
    expect(vinKey(' - ')).toBeNull();
  });
});

describe('registrationKey', () => {
  it('matches a plate typed in either script', () => {
    expect(registrationKey(PLATE)).toBe(PLATE_KEY);
    expect(registrationKey('1234-ab-77')).toBe(PLATE_KEY);
    expect(registrationKey('1234AB77')).toBe(PLATE_KEY);
  });

  it('makes Latin look-alikes Cyrillic', () => {
    expect(registrationKey('ABEKMHOPCTYX')).toBe(CYRILLIC_LOOKALIKES);
  });

  it('is null when nothing is left', () => {
    expect(registrationKey('')).toBeNull();
  });
});
