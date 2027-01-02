import { money } from '@motoservice/domain';
import { describe, expect, it } from 'vitest';
import {
  fill,
  formatCalendarDate,
  formatDate,
  formatDateTime,
  formatFileSize,
  formatInteger,
  formatMoney,
  formatPercent,
  formatQuantity,
  formatReading,
  formatTime,
  formatUtcOffset,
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

describe('formatUtcOffset', () => {
  // Winter and summer north of the equator.
  const winter = Date.UTC(2026, 11, 30, 21, 30);
  const summer = Date.UTC(2026, 6, 1, 12);

  it('shows how far a timezone is from UTC, to the minute', () => {
    expect(formatUtcOffset('Europe/Moscow', winter)).toBe('GMT+3');
    expect(formatUtcOffset('Asia/Kolkata', winter)).toBe('GMT+5:30');
    expect(formatUtcOffset('America/St_Johns', winter)).toBe('GMT-3:30');
  });

  it('shows the offset at the moment given, which daylight saving time changes', () => {
    expect(formatUtcOffset('Europe/Berlin', winter)).toBe('GMT+1');
    expect(formatUtcOffset('Europe/Berlin', summer)).toBe('GMT+2');
  });

  it('refuses a timezone that does not exist', () => {
    expect(() => formatUtcOffset('Europe/Nowhere', winter)).toThrow(RangeError);
  });
});

describe('fill', () => {
  it('puts each value in its placeholders', () => {
    expect(fill('Step {step} of {total}', { step: 1, total: 3 })).toBe('Step 1 of 3');
    expect(fill('{zone} ({zone})', { zone: 'Europe/Moscow' })).toBe(
      'Europe/Moscow (Europe/Moscow)',
    );
  });

  it('leaves a placeholder it has no value for, even one an object inherits', () => {
    expect(fill('{step} of {total}', { step: 2 })).toBe('2 of {total}');
    expect(fill('{toString}', {})).toBe('{toString}');
  });

  it('puts values in as they are, without reading them as patterns or placeholders', () => {
    expect(fill('{a}', { a: '$& $1' })).toBe('$& $1');
    expect(fill('{a} {b}', { a: '{b}', b: 'x' })).toBe('{b} x');
  });
});

describe('formatFileSize', () => {
  it('takes the largest unit the size fills, with a decimal under ten', () => {
    expect(formatFileSize(0)).toBe(`0${NBSP}Б`);
    expect(formatFileSize(1023)).toBe(`1${NBSP}023${NBSP}Б`);
    expect(formatFileSize(1024)).toBe(`1${NBSP}кБ`);
    expect(formatFileSize(8485)).toBe(`8,3${NBSP}кБ`);
    expect(formatFileSize(12.3 * 1024 * 1024)).toBe(`12${NBSP}МБ`);
    expect(formatFileSize(1.25 * 1024 ** 3)).toBe(`1,3${NBSP}ГБ`);
    expect(formatFileSize(5 * 1024 ** 5)).toBe(`5${NBSP}120${NBSP}ТБ`);
  });
});

describe('formatInteger', () => {
  it('groups the digits', () => {
    expect(formatInteger(12_345)).toBe(`12${NBSP}345`);
    expect(formatInteger(999)).toBe('999');
    expect(formatInteger(0)).toBe('0');
  });

  it('refuses what is not a whole number', () => {
    expect(() => formatInteger(1.5)).toThrow(RangeError);
  });
});

describe('formatReading', () => {
  it('shows mileage in whole units of its unit', () => {
    expect(formatReading(12_345, 'km')).toBe(`12${NBSP}345${NBSP}км`);
    expect(formatReading(0, 'km')).toBe(`0${NBSP}км`);
    expect(formatReading(1, 'mi')).toBe(`1${NBSP}миля`);
    expect(formatReading(3, 'mi')).toBe(`3${NBSP}мили`);
    expect(formatReading(12_345, 'mi')).toBe(`12${NBSP}345${NBSP}миль`);
  });

  it('shows engine hours, held in tenths, with their tenth', () => {
    expect(formatReading(1234, 'h')).toBe(`123,4${NBSP}ч`);
    expect(formatReading(500, 'h')).toBe(`50,0${NBSP}ч`);
    expect(formatReading(5, 'h')).toBe(`0,5${NBSP}ч`);
    expect(formatReading(1_234_567, 'h')).toBe(`123${NBSP}456,7${NBSP}ч`);
  });

  it('shows a unit it does not know by its code', () => {
    expect(formatReading(12_345, 'nm')).toBe(`12${NBSP}345 nm`);
  });
});
