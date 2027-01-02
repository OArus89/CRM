import { describe, expect, it } from 'vitest';
import { isCalendarDate } from './calendar.ts';

describe('isCalendarDate', () => {
  it('takes the days of the calendar', () => {
    for (const date of ['2027-01-01', '2026-12-31', '2027-04-30', '1900-01-01', '9999-12-31']) {
      expect(isCalendarDate(date), date).toBe(true);
    }
  });

  it('takes 29 February only in a leap year: every fourth, but not a century not divisible by 400', () => {
    expect(isCalendarDate('2024-02-29')).toBe(true);
    expect(isCalendarDate('2000-02-29')).toBe(true);
    expect(isCalendarDate('2026-02-29')).toBe(false);
    expect(isCalendarDate('1900-02-29')).toBe(false);
  });

  it('refuses a day or a month the calendar lacks, though its pattern is right', () => {
    for (const date of [
      '2026-02-30',
      '2026-04-31',
      '2026-13-01',
      '2027-20-01',
      '2026-00-10',
      '2026-01-00',
      '2026-01-32',
    ]) {
      expect(isCalendarDate(date), date).toBe(false);
    }
  });

  it('refuses any other way of writing a date', () => {
    for (const date of [
      '',
      '2027-1-5',
      '15.01.2027',
      '2027-01-15T00:00',
      ' 2027-01-15',
      '2027/01/15',
    ]) {
      expect(isCalendarDate(date), JSON.stringify(date)).toBe(false);
    }
  });
});
