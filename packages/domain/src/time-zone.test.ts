import { describe, expect, it } from 'vitest';
import { canonicalTimeZone, wallClock } from './time-zone.ts';

describe('canonicalTimeZone', () => {
  it('takes IANA zone names, as the database spells them', () => {
    expect(canonicalTimeZone('Europe/Moscow')).toBe('Europe/Moscow');
    expect(canonicalTimeZone('europe/moscow')).toBe('Europe/Moscow');
    expect(canonicalTimeZone('Asia/Yekaterinburg')).toBe('Asia/Yekaterinburg');
    expect(canonicalTimeZone('UTC')).toBe('UTC');
    expect(canonicalTimeZone('Etc/GMT-3')).toBe('Etc/GMT-3');
  });

  it('refuses what names no zone, offsets included', () => {
    for (const name of ['', 'Mars/Olympus', '+03:00', 'Europe/', '../Europe/Moscow', ' UTC']) {
      expect(canonicalTimeZone(name), JSON.stringify(name)).toBeUndefined();
    }
  });
});

describe('wallClock', () => {
  it('gives the date and hour of the zone, not of the host', () => {
    // 2026-12-31 22:30 UTC is already the new year in Moscow, three hours ahead.
    const instant = Date.UTC(2026, 11, 31, 22, 30);

    expect(wallClock(instant, 'UTC')).toEqual({ date: '2026-12-31', hour: 22 });
    expect(wallClock(instant, 'Europe/Moscow')).toEqual({ date: '2027-01-01', hour: 1 });
    expect(wallClock(instant, 'America/New_York')).toEqual({ date: '2026-12-31', hour: 17 });
  });

  it('counts midnight as hour 0, and follows daylight saving time', () => {
    expect(wallClock(Date.UTC(2026, 5, 1, 21, 0), 'Europe/Moscow')).toEqual({
      date: '2026-06-02',
      hour: 0,
    });
    // Berlin is an hour ahead of UTC in winter and two in summer.
    expect(wallClock(Date.UTC(2026, 0, 15, 12), 'Europe/Berlin').hour).toBe(13);
    expect(wallClock(Date.UTC(2026, 6, 15, 12), 'Europe/Berlin').hour).toBe(14);
  });
});
