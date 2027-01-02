import {
  formatMoneyDecimal,
  money,
  parseMoney,
  SERVICE_PRICE_MAX,
  type Money,
} from '@motoservice/domain';

/** What the form makes of a price as typed (docs/modules/services.md, The price). */
export type PriceReading =
  | { readonly kind: 'price'; readonly price: Money }
  /** Nothing typed: the price is required, though it may be 0. */
  | { readonly kind: 'blank' }
  /** No amount: letters, a third decimal, digits grouped wrongly. */
  | { readonly kind: 'invalid' }
  | { readonly kind: 'negative' }
  /** Above SERVICE_PRICE_MAX. */
  | { readonly kind: 'too_high' };

function readsAsAmount(text: string): boolean {
  try {
    parseMoney(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * TEXT, typed as a base price in the workshop's currency, as the server takes it: whole minor
 * units from 0 to SERVICE_PRICE_MAX. It reads as `parseMoney` reads, so «1500», «1 500,50» and
 * «1500.5» are prices.
 */
export function readPrice(text: string): PriceReading {
  if (text.trim() === '') return { kind: 'blank' };
  let price: Money;
  try {
    price = parseMoney(text);
  } catch {
    // parseMoney refuses an amount too large to hold exactly, as well as text that is no amount.
    // With each digit made a 0, the first reads, as 0, and the second still doesn't.
    if (!readsAsAmount(text.replace(/\d/g, '0'))) return { kind: 'invalid' };
    return text.trim().startsWith('-') ? { kind: 'negative' } : { kind: 'too_high' };
  }
  if (price < 0) return { kind: 'negative' };
  if (price > SERVICE_PRICE_MAX) return { kind: 'too_high' };
  return { kind: 'price', price };
}

/**
 * A stored PRICE, in minor units, as the form starts from it: «1500,00». Without spaces between
 * the digit groups, so that a digit typed into the middle still makes a price.
 */
export function priceInput(price: number): string {
  return formatMoneyDecimal(money(price)).replace('.', ',');
}
