import { SERVICE_PRICE_MAX } from '@motoservice/domain';
import { describe, expect, it } from 'vitest';
import { priceInput, readPrice } from './price.ts';

describe('readPrice', () => {
  it.each([
    ['1500', 150_000],
    ['1 500,50', 150_050],
    ['1\u00a0500,50', 150_050],
    ['1500.5', 150_050],
    ['  42 ', 4_200],
    ['0', 0],
    ['0,00', 0],
    ['-0', 0],
    ['99 999 999,99', SERVICE_PRICE_MAX],
  ])('reads %j as a price', (text, price) => {
    expect(readPrice(text)).toEqual({ kind: 'price', price });
  });

  it('tells nothing typed from what is no price', () => {
    expect(readPrice('')).toEqual({ kind: 'blank' });
    expect(readPrice('   ')).toEqual({ kind: 'blank' });
    for (const text of ['abc', '1,555', '100 50', '1e3', '+1', '.5', '1,', '--1', '1500 RUB']) {
      expect(readPrice(text)).toEqual({ kind: 'invalid' });
    }
  });

  it('refuses a negative price, however large', () => {
    for (const text of ['-5', '-0,01', '-1 000', '-99999999999999999999']) {
      expect(readPrice(text)).toEqual({ kind: 'negative' });
    }
  });

  it('refuses a price above the highest, however large', () => {
    for (const text of [
      '100000000,00',
      '100 000 000',
      // Past what a number holds exactly, which parseMoney itself refuses.
      '99999999999999999999',
      '9 999 999 999 999 999 999,99',
    ]) {
      expect(readPrice(text)).toEqual({ kind: 'too_high' });
    }
  });
});

describe('priceInput', () => {
  it('writes a stored price with its kopecks and without digit groups', () => {
    expect(priceInput(150_000)).toBe('1500,00');
    expect(priceInput(150_050)).toBe('1500,50');
    expect(priceInput(7)).toBe('0,07');
    expect(priceInput(0)).toBe('0,00');
    expect(priceInput(SERVICE_PRICE_MAX)).toBe('99999999,99');
  });

  it('reads back as the same price', () => {
    for (const price of [0, 1, 99, 150_000, 123_456_789, SERVICE_PRICE_MAX]) {
      expect(readPrice(priceInput(price))).toEqual({ kind: 'price', price });
    }
  });
});
