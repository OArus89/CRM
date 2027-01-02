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

/** The longest a vehicle's make may be. */
export const VEHICLE_MAKE_MAX_LENGTH = 100;

/** The longest a vehicle's model may be. */
export const VEHICLE_MODEL_MAX_LENGTH = 100;

/** The longest a VIN or frame number may be: frame numbers of older vehicles vary. */
export const VEHICLE_VIN_MAX_LENGTH = 50;

/** The longest a registration number may be. */
export const VEHICLE_REGISTRATION_MAX_LENGTH = 20;

/**
 * The fewest letters and digits a search query needs to be looked for in VINs and registration
 * numbers (docs/modules/vehicles.md, Search): one or two are in most of them. Words of the make and
 * model need no minimum.
 */
export const VEHICLE_KEY_QUERY_MIN_LENGTH = 3;

/** The longest a vehicle's colour may be. */
export const VEHICLE_COLOR_MAX_LENGTH = 50;

/** The longest a vehicle's notes may be. */
export const VEHICLE_NOTES_MAX_LENGTH = 2000;

/** The earliest model year; the latest is next year in the workshop's time zone. */
export const VEHICLE_YEAR_MIN = 1900;

/** The latest model year the request schema takes; the use case holds it to next year. */
export const VEHICLE_YEAR_MAX = 2100;

/** The smallest and largest engine displacement, in cm³. */
export const ENGINE_CC_MIN = 1;
export const ENGINE_CC_MAX = 10_000;

/** The largest reading: mileage in whole units, engine hours in tenths. */
export const READING_VALUE_MAX = 100_000_000;

/** The longest a reason for an out-of-order reading or a unit change may be. */
export const READING_REASON_MAX_LENGTH = 500;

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

/**
 * Where a reading came from: entered by hand, or with a work order, whose id is then its
 * `source_id` (docs/modules/work-orders.md). Storage contracts add their own.
 */
export const READING_SOURCES = ['manual', 'work_order'] as const;
