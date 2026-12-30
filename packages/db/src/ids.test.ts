import { describe, expect, it } from 'vitest';
import { newId } from './ids.ts';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The time a UUIDv7 holds: its first 48 bits. */
const timeOf = (id: string): number => Number.parseInt(id.replace('-', '').slice(0, 12), 16);

// The generator remembers the last ID it made, so each test starts later than the one before.
const START = 1_798_632_000_000;

describe('newId', () => {
  it('makes a UUIDv7 that holds the time it was made', () => {
    const id = newId(START);

    expect(id).toMatch(UUID_V7);
    expect(timeOf(id)).toBe(START);
  });

  it('keeps the IDs of one millisecond in order, and never repeats one', () => {
    const ids = Array.from({ length: 10_000 }, () => newId(START + 1_000));

    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id, index) => index === 0 || (ids[index - 1] ?? '') < id)).toBe(true);
    expect(ids.every((id) => UUID_V7.test(id))).toBe(true);
  });

  it('keeps sorting after the last ID when the clock goes back', () => {
    const before = newId(START + 2_000);
    const after = newId(START + 1_500);

    expect(after > before).toBe(true);
    expect(timeOf(after)).toBe(START + 2_000);
  });

  it('refuses a time that is not epoch milliseconds, and the next ID is unaffected', () => {
    const before = newId(START + 3_000);
    for (const time of [(START + 4_000) * 1_000, Number.NaN, START + 4_000.5, -1]) {
      expect(() => newId(time), String(time)).toThrow(RangeError);
    }
    const after = newId(START + 3_001);

    expect(after > before).toBe(true);
    expect(timeOf(after)).toBe(START + 3_001);
  });
});
