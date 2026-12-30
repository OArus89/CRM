import { describe, expect, it } from 'vitest';
import { canonicalTimeZone } from './time-zone.ts';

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
