/**
 * The order of a reading history (spec §6, docs/modules/vehicles.md, Readings): the readings of
 * one vehicle, type and unit, by date, then by when they were entered, then by id. So an older
 * reading can be entered later, and several readings can share a date.
 */

/** A reading, as much of it as its place in a history needs. */
export interface OrderedReading {
  readonly id: string;
  readonly type: string;
  readonly unit: string;
  readonly value: number;
  /** YYYY-MM-DD, in the workshop's time zone. */
  readonly takenOn: string;
  /** When it was entered, in epoch milliseconds. */
  readonly createdAt: number;
}

/** Below 0 when A comes before B in the order of a history, above 0 when after. */
export function compareReadings(a: OrderedReading, b: OrderedReading): number {
  if (a.takenOn !== b.takenOn) return a.takenOn < b.takenOn ? -1 : 1;
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The readings around a new one, in the history of its type and unit. */
export interface ReadingNeighbours<T extends OrderedReading> {
  /** The last reading dated on or before the new one's date: it comes before it. */
  readonly previous: T | null;
  /** The first reading dated after it. */
  readonly next: T | null;
}

/**
 * The readings of HISTORY that a new reading of TYPE and UNIT, dated TAKEN_ON, goes between. It is
 * entered after every reading there, so it comes after those of its own date.
 */
export function readingNeighbours<T extends OrderedReading>(
  history: readonly T[],
  reading: { readonly type: string; readonly unit: string; readonly takenOn: string },
): ReadingNeighbours<T> {
  let previous: T | null = null;
  let next: T | null = null;
  for (const each of history) {
    if (each.type !== reading.type || each.unit !== reading.unit) continue;
    if (each.takenOn <= reading.takenOn) {
      if (previous === null || compareReadings(each, previous) > 0) previous = each;
    } else if (next === null || compareReadings(each, next) < 0) {
      next = each;
    }
  }
  return { previous, next };
}

/**
 * Where a new reading stands between its neighbours: in order, lower than the one before it, or
 * higher than the one after it. The last two need `readings.lower` and a reason.
 */
export type ReadingPlace = 'in_order' | 'lower' | 'higher';

/** Where a new reading of VALUE stands between its NEIGHBOURS. Equal to either is in order. */
export function readingPlace(
  value: number,
  neighbours: ReadingNeighbours<OrderedReading>,
): ReadingPlace {
  if (neighbours.previous !== null && value < neighbours.previous.value) return 'lower';
  if (neighbours.next !== null && value > neighbours.next.value) return 'higher';
  return 'in_order';
}
