/**
 * The categories of a client's vehicle (spec §9.3, docs/modules/vehicles.md). Spec §9.3 calls the
 * list extensible: a release adds a code here and its name to the catalog, and the database has no
 * CHECK on it. A client shows a code it doesn't know as `other`.
 */
export const VEHICLE_CATEGORIES = ['motorcycle', 'scooter', 'atv', 'snowmobile', 'other'] as const;

export type VehicleCategory = (typeof VEHICLE_CATEGORIES)[number];

const CATEGORIES: ReadonlySet<string> = new Set(VEHICLE_CATEGORIES);

export function isVehicleCategory(value: string): value is VehicleCategory {
  return CATEGORIES.has(value);
}

/** The units of a vehicle's odometer. */
export const MILEAGE_UNITS = ['km', 'mi'] as const;

export type MileageUnit = (typeof MILEAGE_UNITS)[number];

/**
 * What a reading measures (spec §6): mileage, in whole units of the vehicle's odometer, or engine
 * hours, in tenths of an hour. They are separate histories.
 */
export const READING_TYPES = ['mileage', 'engine_hours'] as const;

export type ReadingType = (typeof READING_TYPES)[number];

/** The unit of an engine-hours reading. */
export const ENGINE_HOURS_UNIT = 'h';

/** Where a reading came from: entered by hand, in R1. Work orders and storage add their own. */
export const READING_SOURCES = ['manual'] as const;
