import { money } from '@motoservice/domain';
import { describe, expect, it } from 'vitest';
import {
  formatCalendarDate,
  formatDate,
  formatDateTime,
  formatMoney,
  formatPercent,
  formatQuantity,
  formatTime,
  plural,
} from './format.ts';

/** Russian puts a no-break space between digit groups and before a sign such as ₽ or %. */
const NBSP = '\u00a0';

describe('formatMoney', () => {
  it('shows minor units in the currency, exactly', () => {
    expect(formatMoney(money(123_450), 'RUB')).toBe(`1${NBSP}234,50${NBSP}₽`);
    expect(formatMoney(money(-123_450), 'RUB')).toBe(`-1${NBSP}234,50${NBSP}₽`);
    expect(formatMoney(money(7), 'RUB')).toBe(`0,07${NBSP}₽`);
    expect(formatMoney(money(123_450), 'USD')).toBe(`1${NBSP}234,50${NBSP}$`);
    // Past where a float of rubles would lose the kopecks.
    expect(formatMoney(money(9_007_199_254_740_991), 'RUB')).toBe(
      `90${NBSP}071${NBSP}992${NBSP}547${NBSP}409,91${NBSP}₽`,
    );
  });
});

describe('formatQuantity', () => {
  it('shows thousandths without trailing zeros', () => {
    expect(formatQuantity(1_500)).toBe('1,5');
    expect(formatQuantity(1_234_567)).toBe(`1${NBSP}234,567`);
    expect(formatQuantity(5)).toBe('0,005');
    expect(formatQuantity(-2_000)).toBe('-2');
  });

  it('refuses what is not a whole number of thousandths', () => {
    expect(() => formatQuantity(1.5)).toThrow(RangeError);
  });
});

describe('formatPercent', () => {
  it('shows basis points as a percentage', () => {
    expect(formatPercent(1_250)).toBe(`12,5${NBSP}%`);
    expect(formatPercent(1)).toBe(`0,01${NBSP}%`);
    expect(formatPercent(10_000)).toBe(`100${NBSP}%`);
  });
});

describe('plural', () => {
  const forms = {
    one: '{count} one',
    few: '{count} few',
    many: '{count} many',
    other: '{count} other',
  };

  it('picks the Russian plural form and puts the number in it', () => {
    expect([0, 1, 2, 5, 11, 21, 22, 1.5].map((count) => plural(count, forms))).toEqual([
      '0 many',
      '1 one',
      '2 few',
      '5 many',
      '11 many',
      '21 one',
      '22 few',
      '1,5 other',
    ]);
    expect(plural(1_000_001, forms)).toBe(`1${NBSP}000${NBSP}001 one`);
  });
});

describe('dates and times', () => {
  // 21:30 UTC on 30 December: already the 31st in Moscow and in Vladivostok.
  const moment = Date.UTC(2026, 11, 30, 21, 30);

  it("shows a moment in the workshop's timezone, whatever the host's", () => {
    expect(formatDateTime(moment, 'Europe/Moscow')).toBe('31.12.2026, 00:30');
    expect(formatDateTime(moment, 'UTC')).toBe('30.12.2026, 21:30');
    expect(formatDate(moment, 'Asia/Vladivostok')).toBe('31.12.2026');
    expect(formatTime(moment, 'Asia/Vladivostok')).toBe('07:30');
  });

  it('refuses what is not epoch milliseconds, and a timezone that does not exist', () => {
    expect(() => formatDate(Number.NaN, 'Europe/Moscow')).toThrow(RangeError);
    expect(() => formatDate(moment, 'Europe/Nowhere')).toThrow(RangeError);
  });

  it('shows a date without a time as it is written', () => {
    expect(formatCalendarDate('2026-12-30')).toBe('30.12.2026');
    expect(formatCalendarDate('2024-02-29')).toBe('29.02.2024');
  });

  it('refuses a date that is not YYYY-MM-DD, or does not exist', () => {
    for (const date of ['30.12.2026', '2026-12-3', '2026-02-29', '2026-13-01', '0099-01-01']) {
      expect(() => formatCalendarDate(date), date).toThrow(RangeError);
    }
  });
});
