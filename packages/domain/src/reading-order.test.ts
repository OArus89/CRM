import { describe, expect, it } from 'vitest';
import {
  compareReadings,
  readingNeighbours,
  readingPlace,
  type OrderedReading,
} from './reading-order.ts';

let entered = 0;

/** A reading entered after every one made before it, as the server stamps them. */
function reading(
  takenOn: string,
  value: number,
  options: { type?: string; unit?: string; id?: string; createdAt?: number } = {},
): OrderedReading {
  entered += 1;
  return {
    id: options.id ?? `r${String(entered).padStart(4, '0')}`,
    type: options.type ?? 'mileage',
    unit: options.unit ?? 'km',
    value,
    takenOn,
    createdAt: options.createdAt ?? entered,
  };
}

const mileage = (takenOn: string) => ({ type: 'mileage', unit: 'km', takenOn });

describe('compareReadings', () => {
  it('orders by date, then by entry, then by id', () => {
    const early = reading('2026-11-01', 10_000, { createdAt: 50 });
    const late = reading('2026-12-01', 12_345, { createdAt: 10 });
    expect(compareReadings(early, late)).toBeLessThan(0);
    expect(compareReadings(late, early)).toBeGreaterThan(0);

    const first = reading('2026-12-01', 1, { createdAt: 5 });
    const second = reading('2026-12-01', 1, { createdAt: 6 });
    expect(compareReadings(first, second)).toBeLessThan(0);

    const a = reading('2026-12-01', 1, { createdAt: 7, id: 'a' });
    const b = reading('2026-12-01', 1, { createdAt: 7, id: 'b' });
    expect(compareReadings(a, b)).toBeLessThan(0);
    expect(compareReadings(a, a)).toBe(0);
  });

  it('sorts a history newest first when reversed', () => {
    const history = [
      reading('2026-12-01', 3),
      reading('2026-11-01', 1),
      reading('2026-12-01', 4),
      reading('2026-11-15', 2),
    ];
    expect([...history].sort(compareReadings).map(({ value }) => value)).toEqual([1, 2, 3, 4]);
  });
});

describe('readingNeighbours', () => {
  const november = reading('2026-11-01', 10_000);
  const december = reading('2026-12-01', 12_345);
  const history = [december, november];

  it('finds the last reading dated on or before the new one, and the first after it', () => {
    expect(readingNeighbours(history, mileage('2026-11-15'))).toEqual({
      previous: november,
      next: december,
    });
    expect(readingNeighbours(history, mileage('2026-12-05'))).toEqual({
      previous: december,
      next: null,
    });
    expect(readingNeighbours(history, mileage('2026-10-01'))).toEqual({
      previous: null,
      next: november,
    });
  });

  it('puts the new reading after those of its own date, the latest entered of them before it', () => {
    const morning = reading('2026-12-10', 13_000);
    const evening = reading('2026-12-10', 13_100);
    // Entered first, though its id sorts last: the id counts only within one instant.
    const first = reading('2026-12-10', 12_900, { createdAt: 1, id: 'zz' });
    expect(readingNeighbours([evening, first, morning, ...history], mileage('2026-12-10'))).toEqual(
      { previous: evening, next: null },
    );
    expect(readingNeighbours([morning, ...history], mileage('2026-12-01'))).toEqual({
      previous: december,
      next: morning,
    });
  });

  it('keeps to the type and unit: mileage in another unit, and engine hours, are other histories', () => {
    const miles = reading('2026-11-20', 9_000, { unit: 'mi' });
    const hours = reading('2026-11-20', 500, { type: 'engine_hours', unit: 'h' });
    const mixed = [miles, hours, ...history];
    expect(readingNeighbours(mixed, mileage('2026-11-25'))).toEqual({
      previous: november,
      next: december,
    });
    expect(
      readingNeighbours(mixed, { type: 'engine_hours', unit: 'h', takenOn: '2026-11-25' }),
    ).toEqual({ previous: hours, next: null });
    expect(
      readingNeighbours(mixed, { type: 'mileage', unit: 'mi', takenOn: '2026-11-01' }),
    ).toEqual({ previous: null, next: miles });
  });

  it('finds none in an empty history', () => {
    expect(readingNeighbours([], mileage('2026-12-01'))).toEqual({ previous: null, next: null });
  });
});

describe('readingPlace', () => {
  const previous = reading('2026-11-01', 10_000);
  const next = reading('2026-12-01', 12_345);

  it('is in order between its neighbours, or equal to either', () => {
    expect(readingPlace(11_000, { previous, next })).toBe('in_order');
    expect(readingPlace(10_000, { previous, next })).toBe('in_order');
    expect(readingPlace(12_345, { previous, next })).toBe('in_order');
    expect(readingPlace(0, { previous: null, next: null })).toBe('in_order');
  });

  it('is lower than the one before it, or higher than the one after it', () => {
    expect(readingPlace(9_999, { previous, next })).toBe('lower');
    expect(readingPlace(12_346, { previous, next })).toBe('higher');
    expect(readingPlace(13_000, { previous: null, next })).toBe('higher');
    expect(readingPlace(1, { previous, next: null })).toBe('lower');
  });

  it('is lower first, when a history out of order puts the value beyond both', () => {
    const high = reading('2026-11-01', 12_000);
    const low = reading('2026-12-01', 10_000);
    expect(readingPlace(11_000, { previous: high, next: low })).toBe('lower');
  });
});
