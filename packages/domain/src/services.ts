/**
 * What the price of a service in the price list is for (spec §9.5, docs/modules/services.md): the
 * job as a whole, an hour of work, each item or each set. A release may add a unit: it adds a code
 * here and its name to the catalog, and the database has no CHECK on it. A client shows a code it
 * doesn't know as a unit in general.
 */
export const SERVICE_UNITS = ['service', 'hour', 'piece', 'set'] as const;

export type ServiceUnit = (typeof SERVICE_UNITS)[number];

const UNITS: ReadonlySet<string> = new Set(SERVICE_UNITS);

export function isServiceUnit(value: string): value is ServiceUnit {
  return UNITS.has(value);
}

/** The longest a service's name may be. */
export const SERVICE_NAME_MAX_LENGTH = 200;

/** The longest a service's category may be. */
export const SERVICE_CATEGORY_MAX_LENGTH = 100;

/** The longest a service's description may be. */
export const SERVICE_DESCRIPTION_MAX_LENGTH = 2000;

/**
 * The highest base price of a service, in minor units of the workshop's currency: 99 999 999,99
 * for RUB. The lowest is 0, a price agreed for each order and entered on its line.
 */
export const SERVICE_PRICE_MAX = 9_999_999_999;
