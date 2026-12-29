/**
 * Money as a whole number of minor units (kopecks for RUB).
 *
 * Amounts never pass through floating point (architecture D4): they are stored
 * as INTEGER minor units, added as integers, and parsed from decimal strings
 * digit by digit. Locale-aware formatting for the UI lives in packages/i18n.
 */
declare const moneyBrand: unique symbol;

export type Money = number & { readonly [moneyBrand]: true };

export class InvalidMoneyError extends Error {
  override name = 'InvalidMoneyError';
}

const MINOR_PER_MAJOR = 100n;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

/** Wraps a whole number of minor units. Throws on fractions, NaN, infinities and unsafe integers. */
export function money(minorUnits: number): Money {
  if (!Number.isSafeInteger(minorUnits)) {
    throw new InvalidMoneyError(
      `Money must be a safe integer number of minor units, got ${String(minorUnits)}`,
    );
  }
  // Normalize -0, so that equal amounts are always identical.
  return (minorUnits === 0 ? 0 : minorUnits) as Money;
}

export const ZERO_MONEY: Money = money(0);

// The operands are safe integers, so an exact sum outside the safe range is
// rejected by money() instead of silently losing precision.
export function addMoney(a: Money, b: Money): Money {
  return money(a + b);
}

export function subtractMoney(a: Money, b: Money): Money {
  return money(a - b);
}

export function negateMoney(amount: Money): Money {
  return money(0 - amount);
}

export function sumMoney(amounts: Iterable<Money>): Money {
  let total = ZERO_MONEY;
  for (const amount of amounts) total = addMoney(total, amount);
  return total;
}

// A space, or the no-break and narrow no-break spaces of ru-RU number formatting.
const GROUP_SEPARATOR = /[ \u00A0\u202F]/g;

// Plain digits, or digits grouped in threes by one separator ("1 234 567");
// then at most two decimals after "." or ",".
const DECIMAL_AMOUNT = /^(-)?(\d{1,3}(?:[ \u00A0\u202F]\d{3})+|\d+)(?:[.,](\d{1,2}))?$/;

/**
 * Parses an amount in major units written as a decimal string, such as
 * "1234.5", "1 234,56" or "-10".
 *
 * Spaces are accepted only between groups of exactly three digits, so a typo
 * such as "100 50" is rejected instead of becoming 10050.
 */
export function parseMoney(input: string): Money {
  const match = DECIMAL_AMOUNT.exec(input.trim());
  if (!match) throw new InvalidMoneyError(`Not a money amount: "${input}"`);

  const [, sign, groupedWhole = '', fraction = ''] = match;
  const whole = groupedWhole.replace(GROUP_SEPARATOR, '');
  const minor = BigInt(whole) * MINOR_PER_MAJOR + BigInt(fraction.padEnd(2, '0'));
  const signed = sign ? -minor : minor;
  if (signed > MAX_SAFE || signed < MIN_SAFE) {
    throw new InvalidMoneyError(`Money amount out of range: "${input}"`);
  }
  return money(Number(signed));
}

/** Formats as a plain decimal string in major units, such as "1234.50" or "-0.07", for APIs, CSV and logs. */
export function formatMoneyDecimal(amount: Money): string {
  const absolute = BigInt(Math.abs(amount));
  const whole = absolute / MINOR_PER_MAJOR;
  const fraction = (absolute % MINOR_PER_MAJOR).toString().padStart(2, '0');
  return `${amount < 0 ? '-' : ''}${whole.toString()}.${fraction}`;
}
