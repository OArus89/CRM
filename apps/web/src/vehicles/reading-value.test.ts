import { READING_VALUE_MAX } from '@motoservice/domain';
import { describe, expect, it } from 'vitest';
import { parseReadingValue } from './reading-value.ts';

describe('parseReadingValue', () => {
  it('reads mileage in whole units, past the spaces between digit groups', () => {
    expect(parseReadingValue('12345', 'mileage')).toEqual({ kind: 'value', value: 12_345 });
    expect(parseReadingValue(' 12 345 ', 'mileage')).toEqual({ kind: 'value', value: 12_345 });
    expect(parseReadingValue('12\u00a0345', 'mileage')).toEqual({ kind: 'value', value: 12_345 });
    expect(parseReadingValue('0', 'mileage')).toEqual({ kind: 'value', value: 0 });
  });

  it('reads engine hours in tenths, after a comma or a point', () => {
    expect(parseReadingValue('123,4', 'engine_hours')).toEqual({ kind: 'value', value: 1234 });
    expect(parseReadingValue('123.4', 'engine_hours')).toEqual({ kind: 'value', value: 1234 });
    expect(parseReadingValue('50', 'engine_hours')).toEqual({ kind: 'value', value: 500 });
    expect(parseReadingValue('50,', 'engine_hours')).toEqual({ kind: 'value', value: 500 });
    expect(parseReadingValue('1 234,5', 'engine_hours')).toEqual({ kind: 'value', value: 12_345 });
  });

  it('tells nothing typed from something it cannot read', () => {
    expect(parseReadingValue('', 'mileage')).toEqual({ kind: 'empty' });
    expect(parseReadingValue('  ', 'engine_hours')).toEqual({ kind: 'empty' });
    for (const text of ['12,5', '-5', '1e5', 'abc', '0x10']) {
      expect(parseReadingValue(text, 'mileage')).toEqual({ kind: 'invalid' });
    }
    for (const text of ['123,45', ',5', '1,2,3', '-1', 'abc']) {
      expect(parseReadingValue(text, 'engine_hours')).toEqual({ kind: 'invalid' });
    }
  });

  it('refuses more than the server takes', () => {
    expect(parseReadingValue(String(READING_VALUE_MAX), 'mileage')).toEqual({
      kind: 'value',
      value: READING_VALUE_MAX,
    });
    expect(parseReadingValue(String(READING_VALUE_MAX + 1), 'mileage')).toEqual({
      kind: 'too_large',
    });
    expect(parseReadingValue('99999999999999999999', 'mileage')).toEqual({ kind: 'too_large' });
    expect(parseReadingValue(String(READING_VALUE_MAX / 10 + 1), 'engine_hours')).toEqual({
      kind: 'too_large',
    });
  });
});
