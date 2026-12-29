import { describe, expect, it } from 'vitest';
import {
  addMoney,
  formatMoneyDecimal,
  InvalidMoneyError,
  money,
  negateMoney,
  parseMoney,
  subtractMoney,
  sumMoney,
  ZERO_MONEY,
} from './money.ts';

describe('money', () => {
  it('wraps whole minor units', () => {
    expect(money(12_345)).toBe(12_345);
  });

  it.each([0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'rejects %s',
    (value) => {
      expect(() => money(value)).toThrow(InvalidMoneyError);
    },
  );

  it('never produces negative zero', () => {
    expect(Object.is(money(-0), 0)).toBe(true);
    expect(Object.is(negateMoney(ZERO_MONEY), 0)).toBe(true);
  });
});

describe('arithmetic', () => {
  it('is exact where floating point is not (0.10 + 0.20)', () => {
    expect(addMoney(money(10), money(20))).toBe(30);
    expect(subtractMoney(money(100), money(250))).toBe(-150);
    expect(sumMoney([money(10), money(20), money(-5)])).toBe(25);
    expect(sumMoney([])).toBe(0);
  });

  it('refuses to leave the safe integer range', () => {
    expect(() => addMoney(money(Number.MAX_SAFE_INTEGER), money(1))).toThrow(InvalidMoneyError);
    expect(() => subtractMoney(money(Number.MIN_SAFE_INTEGER), money(1))).toThrow(
      InvalidMoneyError,
    );
  });
});

describe('parseMoney', () => {
  it.each([
    ['1234.5', 123_450],
    ['1 234,56', 123_456],
    ['1\u202F234,56', 123_456],
    ['1\u00A0234', 123_400],
    ['12 345 678,90', 1_234_567_890],
    ['-1 000', -100_000],
    ['-10', -1_000],
    ['0.07', 7],
    ['  42 ', 4_200],
    ['-0', 0],
  ])('parses %j', (input, expected) => {
    expect(parseMoney(input)).toBe(expected);
  });

  it.each(['', 'abc', '1.234', '1e3', '1.2.3', '--1', '.5', '1,', '+1', '0x10'])(
    'rejects %j',
    (input) => {
      expect(() => parseMoney(input)).toThrow(InvalidMoneyError);
    },
  );

  // A space is a thousands separator only between groups of exactly three digits:
  // anything else is a typo, never a silently larger amount.
  it.each(['100 50', '1 23 4,56', '1234 567', '1  234', '12\n34', '12\t345', '- 10', '1 234 ,56'])(
    'rejects misplaced whitespace in %j',
    (input) => {
      expect(() => parseMoney(input)).toThrow(InvalidMoneyError);
    },
  );

  it('rejects amounts beyond the safe range', () => {
    expect(() => parseMoney('900719925474099.92')).toThrow(InvalidMoneyError);
  });
});

describe('formatMoneyDecimal', () => {
  it.each([
    [123_450, '1234.50'],
    [-7, '-0.07'],
    [0, '0.00'],
    [100, '1.00'],
  ])('formats %d as %s', (minorUnits, text) => {
    expect(formatMoneyDecimal(money(minorUnits))).toBe(text);
  });

  it('round-trips through parseMoney', () => {
    for (const minorUnits of [0, 1, -1, 99, 100, 123_456_789, -987_654, Number.MAX_SAFE_INTEGER]) {
      expect(parseMoney(formatMoneyDecimal(money(minorUnits)))).toBe(minorUnits);
    }
  });
});
