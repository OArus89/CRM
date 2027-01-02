import { ru } from '@motoservice/i18n';
import { describe, expect, it } from 'vitest';
import { priceText, priceWithUnit, unitName, unitShort, workshopCurrency } from './service-text.ts';

/** Russian puts a no-break space between digit groups and before the currency sign. */
const NBSP = '\u00a0';

const workshop = { name: 'Synthetic workshop', timezone: 'Europe/Moscow' };

describe('workshopCurrency', () => {
  it('is the session’s, or RUB when an older server sends none', () => {
    expect(workshopCurrency({ workshop: { ...workshop, currency: 'USD' } })).toBe('USD');
    expect(workshopCurrency({ workshop })).toBe('RUB');
    expect(workshopCurrency({})).toBe('RUB');
  });

  it('takes RUB for what is no currency code, which Intl would refuse', () => {
    expect(workshopCurrency({ workshop: { ...workshop, currency: 'rub' } })).toBe('RUB');
  });
});

describe('units', () => {
  it('names each unit in short and in full', () => {
    expect(unitShort('hour')).toBe(ru.app.services.unitShort.hour);
    expect(unitShort('set')).toBe(ru.app.services.unitShort.set);
    expect(unitName('service')).toBe(ru.app.services.unitNames.service);
    expect(unitName('piece')).toBe(ru.app.services.unitNames.piece);
  });

  it('shows a unit from a newer server as a unit in general', () => {
    expect(unitShort('kilogram')).toBe(ru.app.services.unknownUnit);
    expect(unitName('kilogram')).toBe(ru.app.services.unknownUnit);
    // Not a property of the catalog object either.
    expect(unitShort('toString')).toBe(ru.app.services.unknownUnit);
  });
});

describe('prices', () => {
  it('shows a price in the workshop’s currency, with its unit in the list', () => {
    expect(priceText(150_000, 'RUB')).toBe(`1${NBSP}500,00${NBSP}\u20bd`);
    expect(priceWithUnit({ price: 150_000, unit: 'hour' }, 'RUB')).toBe(
      `1${NBSP}500,00${NBSP}\u20bd${NBSP}/${NBSP}${ru.app.services.unitShort.hour}`,
    );
    expect(priceWithUnit({ price: 50, unit: 'kilogram' }, 'RUB')).toBe(
      `0,50${NBSP}\u20bd${NBSP}/${NBSP}${ru.app.services.unknownUnit}`,
    );
  });

  it('says a price of 0 is agreed in the order', () => {
    expect(priceText(0, 'RUB')).toBe(ru.app.services.priceInOrder);
    expect(priceWithUnit({ price: 0, unit: 'hour' }, 'RUB')).toBe(ru.app.services.priceInOrder);
  });
});
