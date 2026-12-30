import { describe, expect, it } from 'vitest';
import {
  browserTimeZone,
  timeZoneOptions,
  usableTimeZone,
  workshopTimeZone,
} from './time-zones.ts';

describe('workshopTimeZone', () => {
  const workshop = (timezone: string) => ({ workshop: { name: 'Moto Garage', timezone } });

  it("is the workshop's", () => {
    expect(workshopTimeZone(workshop('Pacific/Chatham'))).toBe('Pacific/Chatham');
  });

  it("is the browser's for a session without one, or with one the browser can't use", () => {
    expect(workshopTimeZone({})).toBe(browserTimeZone());
    expect(workshopTimeZone(workshop('Etc/Unknown'))).toBe(browserTimeZone());
  });
});

describe('usableTimeZone', () => {
  it('keeps a zone the browser can show times in', () => {
    expect(usableTimeZone('Asia/Yekaterinburg')).toBe('Asia/Yekaterinburg');
    expect(usableTimeZone('UTC')).toBe('UTC');
  });

  it('falls back to UTC for a zone the host reports but Intl refuses, or none', () => {
    expect(usableTimeZone('Etc/Unknown')).toBe('UTC');
    expect(usableTimeZone('')).toBe('UTC');
    expect(usableTimeZone(undefined)).toBe('UTC');
  });
});

describe('timeZoneOptions', () => {
  const winter = Date.UTC(2026, 11, 30, 21, 30);

  it('lists the zones in order, each with its offset, and always the one selected', () => {
    const options = timeZoneOptions('UTC', winter);
    const zones = options.map(({ zone }) => zone);

    expect(zones).toEqual([...zones].sort());
    expect(zones).toContain('UTC');
    const moscow = options.find(({ zone }) => zone === 'Europe/Moscow');
    expect(moscow?.label).toContain('GMT+3');
  });
});
