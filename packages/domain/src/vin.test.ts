import { describe, expect, it } from 'vitest';
import { vinCheckDigit, vinWarning } from './vin.ts';

// Synthetic VINs: made up to test the check, matching no real vehicle.

/** The check digit's textbook example, whose check digit is X. */
const WITH_X = '1M8GDM9AXKP042788';
/** A VIN whose sum leaves 0. */
const WITH_ZERO = 'JH2PC40A0XM000001';

describe('vinCheckDigit', () => {
  it('weighs each character, and writes a remainder of 10 as X', () => {
    expect(vinCheckDigit(WITH_X)).toBe('X');
    expect(vinCheckDigit(WITH_ZERO)).toBe('0');
    // Seventeen ones: the weights add up to 89, which leaves 1.
    expect(vinCheckDigit('11111111111111111')).toBe('1');
  });

  it('counts its own position for nothing', () => {
    expect(vinCheckDigit(`${WITH_X.slice(0, 8)}7${WITH_X.slice(9)}`)).toBe('X');
  });

  it('has none for a key of another length, or with a character that counts for nothing', () => {
    expect(vinCheckDigit(WITH_X.slice(1))).toBeUndefined();
    expect(vinCheckDigit(`${WITH_X}1`)).toBeUndefined();
    expect(vinCheckDigit(WITH_X.replace('G', 'I'))).toBeUndefined();
    // The Cyrillic capital DE, which vinKey keeps, since it looks like no Latin letter.
    expect(vinCheckDigit(WITH_X.replace('G', '\u0414'))).toBeUndefined();
  });
});

describe('vinWarning', () => {
  it('finds nothing wrong with a VIN whose check digit matches', () => {
    expect(vinWarning(WITH_X)).toBeNull();
    expect(vinWarning(WITH_ZERO)).toBeNull();
  });

  it('reads the VIN as vinKey keeps it: in capitals, without spaces or dashes', () => {
    expect(vinWarning(WITH_X.toLowerCase())).toBeNull();
    expect(vinWarning(' JH2 PC40-A0XM 000001 ')).toBeNull();
    // The Cyrillic lookalikes of A, C, H, M, P and X, as a Russian keyboard layout types them.
    expect(vinWarning('J\u041d2\u0420\u042140\u04100\u0425\u041c000001')).toBeNull();
  });

  it('warns about a wrong check digit', () => {
    expect(vinWarning(`${WITH_X.slice(0, 8)}7${WITH_X.slice(9)}`)).toBe('check_digit');
    expect(vinWarning(WITH_ZERO.replace('XM', 'XN'))).toBe('check_digit');
    // A letter that looks like no Latin one leaves the sum undone, so the digit can't match.
    expect(vinWarning(WITH_X.replace('G', '\u0414'))).toBe('check_digit');
  });

  it('warns about I, O and Q, in place of the check digit, which they leave undone', () => {
    expect(vinWarning(WITH_X.replace('G', 'I'))).toBe('forbidden_letters');
    expect(vinWarning(WITH_X.replace('0', 'O'))).toBe('forbidden_letters');
    expect(vinWarning(WITH_X.replace('K', 'q'))).toBe('forbidden_letters');
    // The Cyrillic capital O, which vinKey makes the Latin one.
    expect(vinWarning(WITH_X.replace('0', '\u041e'))).toBe('forbidden_letters');
  });

  it('checks nothing in a frame number, which is any length but 17', () => {
    expect(vinWarning('')).toBeNull();
    expect(vinWarning(' - ')).toBeNull();
    expect(vinWarning('HD1-0123456')).toBeNull();
    expect(vinWarning('IOQ12345678')).toBeNull();
    expect(vinWarning(`${WITH_X}9`)).toBeNull();
  });
});
