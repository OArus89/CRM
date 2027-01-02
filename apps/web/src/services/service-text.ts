import type { Service, Session } from '@motoservice/contracts';
import { isServiceUnit, money } from '@motoservice/domain';
import { fill, formatMoney, ru } from '@motoservice/i18n';

/** What an ISO 4217 currency code looks like, as the contract checks it. */
const CURRENCY_CODE = /^[A-Z]{3}$/;

/**
 * The currency of the workshop's prices: the session's, or RUB, the default, from an older server
 * that sends none (docs/modules/services.md, API).
 */
export function workshopCurrency(session: Pick<Session, 'workshop'>): string {
  const currency = session.workshop?.currency;
  return currency !== undefined && CURRENCY_CODE.test(currency) ? currency : 'RUB';
}

/**
 * A unit as a price shows it, in short, as for an hour. A code from a newer server shows as a unit
 * in general (docs/modules/services.md, Units).
 */
export function unitShort(unit: string): string {
  return isServiceUnit(unit) ? ru.app.services.unitShort[unit] : ru.app.services.unknownUnit;
}

/** A unit as the form names it, in full. A code from a newer server shows as a unit in general. */
export function unitName(unit: string): string {
  return isServiceUnit(unit) ? ru.app.services.unitNames[unit] : ru.app.services.unknownUnit;
}

/**
 * A base PRICE, in minor units of CURRENCY, such as 1 500,00 ₽; for 0, a price agreed for each
 * order and entered on its line, the words that say so.
 */
export function priceText(price: number, currency: string): string {
  return price === 0 ? ru.app.services.priceInOrder : formatMoney(money(price), currency);
}

/**
 * A service's base price with its unit in short, as the list shows it, such as 1 500,00 ₽ for an
 * hour; for 0, the words that say it is agreed for each order.
 */
export function priceWithUnit(service: Pick<Service, 'price' | 'unit'>, currency: string): string {
  if (service.price === 0) return ru.app.services.priceInOrder;
  return fill(ru.app.services.priceWithUnit, {
    price: formatMoney(money(service.price), currency),
    unit: unitShort(service.unit),
  });
}
