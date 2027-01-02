import { READING_VALUE_MAX, type ReadingType } from '@motoservice/domain';

/** What the reading dialog makes of a value as typed. */
export type ParsedReadingValue =
  | { readonly kind: 'empty' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'too_large' }
  /** Mileage in whole units; engine hours in tenths of an hour. */
  | { readonly kind: 'value'; readonly value: number };

/** Whole units, as mileage is entered. */
const WHOLE = /^\d+$/;

/** Hours with at most one decimal, after a comma as in Russian, or a point: «123,4». */
const HOURS = /^(\d+)(?:[.,](\d)?)?$/;

/**
 * TEXT, typed as a reading of TYPE, as the server takes it (spec §6): mileage in whole units, and
 * engine hours in tenths of an hour, so «123,4» is 1234. Spaces between digit groups, as in
 * «12 345», are read past.
 */
export function parseReadingValue(text: string, type: ReadingType): ParsedReadingValue {
  const compact = text.replace(/\s/g, '');
  if (compact === '') return { kind: 'empty' };
  let value: number;
  if (type === 'engine_hours') {
    const hours = HOURS.exec(compact);
    if (hours === null) return { kind: 'invalid' };
    value = Number(hours[1]) * 10 + Number(hours[2] ?? '0');
  } else {
    if (!WHOLE.test(compact)) return { kind: 'invalid' };
    value = Number(compact);
  }
  if (!Number.isSafeInteger(value) || value > READING_VALUE_MAX) return { kind: 'too_large' };
  return { kind: 'value', value };
}
