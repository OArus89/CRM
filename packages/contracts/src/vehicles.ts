import {
  ENGINE_CC_MAX,
  ENGINE_CC_MIN,
  MILEAGE_UNITS,
  READING_REASON_MAX_LENGTH,
  READING_TYPES,
  READING_VALUE_MAX,
  VEHICLE_CATEGORIES,
  VEHICLE_COLOR_MAX_LENGTH,
  VEHICLE_KEY_QUERY_MIN_LENGTH,
  VEHICLE_MAKE_MAX_LENGTH,
  VEHICLE_MODEL_MAX_LENGTH,
  VEHICLE_NOTES_MAX_LENGTH,
  VEHICLE_REGISTRATION_MAX_LENGTH,
  VEHICLE_VIN_MAX_LENGTH,
  VEHICLE_YEAR_MAX,
  VEHICLE_YEAR_MIN,
} from '@motoservice/domain';
import { z } from 'zod';
import { archivedQuery, nextCursor, pageQuery } from './common.ts';

const ID = z.string().min(1).max(64);

const CLEARS = 'An empty string or null clears it. In an edit, leave it out to keep it as it is.';

/** The fields a vehicle is created with, and an edit may change (docs/modules/vehicles.md). */
const vehicleFields = {
  category: z
    .enum(VEHICLE_CATEGORIES)
    .describe('The kind of vehicle. A later release may add categories'),
  make: z
    .string()
    .trim()
    .min(1)
    .max(VEHICLE_MAKE_MAX_LENGTH)
    .describe('The make, such as Honda. A vehicle needs one (spec §19 Q15 is open)'),
  model: z
    .string()
    .trim()
    .max(VEHICLE_MODEL_MAX_LENGTH)
    .nullable()
    .optional()
    .describe(`The model, such as CB500X. ${CLEARS}`),
  year: z
    .number()
    .int()
    .min(VEHICLE_YEAR_MIN)
    .max(VEHICLE_YEAR_MAX)
    .nullable()
    .optional()
    .describe(`The model year, no later than next year. Null clears it; leave it out to keep it.`),
  vin: z
    .string()
    .trim()
    .max(VEHICLE_VIN_MAX_LENGTH)
    .nullable()
    .optional()
    .describe(
      `The VIN or frame number, in any case: the server keeps it in capitals. Another vehicle with the same one is a possible duplicate. ${CLEARS}`,
    ),
  registration: z
    .string()
    .trim()
    .max(VEHICLE_REGISTRATION_MAX_LENGTH)
    .nullable()
    .optional()
    .describe(`The registration number, in any case and script. ${CLEARS}`),
  engineCc: z
    .number()
    .int()
    .min(ENGINE_CC_MIN)
    .max(ENGINE_CC_MAX)
    .nullable()
    .optional()
    .describe('Engine displacement in cm³. Null clears it; leave it out to keep it.'),
  color: z.string().trim().max(VEHICLE_COLOR_MAX_LENGTH).nullable().optional().describe(CLEARS),
  mileageUnit: z
    .enum(MILEAGE_UNITS)
    .optional()
    .describe(
      "The unit of the vehicle's odometer, which new mileage readings take: km unless given. After mileage readings, a change needs readings.lower and a reason",
    ),
  notes: z.string().max(VEHICLE_NOTES_MAX_LENGTH).nullable().optional().describe(CLEARS),
};

const confirmDuplicate = z
  .boolean()
  .optional()
  .describe(
    'Save even though another vehicle has the same VIN, as the user chose after the duplicate check. Without it, such a VIN gets POSSIBLE_DUPLICATE, and nothing is saved.',
  );

export const createVehicleRequest = z
  .object({
    clientId: ID.describe('The active client the vehicle belongs to'),
    ...vehicleFields,
    confirmDuplicate,
  })
  .meta({ id: 'CreateVehicleRequest' });

export const updateVehicleRequest = z
  .object({
    version: z
      .number()
      .int()
      .describe('The version of the vehicle as the client read it: an older one gets CONFLICT'),
    clientId: ID.optional().describe('Moves the vehicle to another active client'),
    category: vehicleFields.category.optional(),
    make: vehicleFields.make.optional(),
    model: vehicleFields.model,
    year: vehicleFields.year,
    vin: vehicleFields.vin,
    registration: vehicleFields.registration,
    engineCc: vehicleFields.engineCc,
    color: vehicleFields.color,
    mileageUnit: vehicleFields.mileageUnit,
    notes: vehicleFields.notes,
    reason: z
      .string()
      .trim()
      .max(READING_REASON_MAX_LENGTH)
      .optional()
      .describe(
        'Why the mileage unit changes, when the vehicle already has mileage readings. A blank one is none: REASON_REQUIRED',
      ),
    confirmDuplicate,
  })
  .meta({ id: 'UpdateVehicleRequest' });

export const vehicleReading = z
  .object({
    id: z.string(),
    type: z.string().describe(`${READING_TYPES.join(' or ')}`),
    value: z
      .number()
      .int()
      .describe(
        'Mileage in whole units of unit; engine hours in tenths of an hour (1234 is 123.4 h)',
      ),
    unit: z.string().describe('km or mi for mileage, h for engine hours'),
    takenOn: z
      .string()
      .describe("The date of the reading, YYYY-MM-DD, in the workshop's time zone"),
    reason: z
      .string()
      .nullable()
      .describe('Why the reading breaks the order of its history; null when it keeps it'),
    authorId: z.string().describe('The user who entered it'),
    authorName: z.string().describe("That user's display name"),
    createdAt: z.number().int().describe('When it was entered, in epoch milliseconds'),
    workOrderId: z
      .string()
      .nullable()
      // Added after the first release, so optional: a newer app still reads an older server's
      // answer, which has none.
      .optional()
      .describe(
        'The work order the reading was entered with; null for one entered by hand. Older servers send none',
      ),
  })
  .meta({ id: 'VehicleReading' });

export const vehicle = z
  .object({
    id: z.string(),
    clientId: z.string().describe('The current client'),
    clientName: z
      .string()
      .nullable()
      .describe("The current client's name; null for a caller without clients.read"),
    category: z
      .string()
      .describe(
        `Such as ${VEHICLE_CATEGORIES.join(', ')}. A client shows a category it doesn't know as other`,
      ),
    make: z.string().nullable(),
    model: z.string().nullable(),
    year: z.number().int().nullable(),
    vin: z.string().nullable(),
    registration: z.string().nullable(),
    engineCc: z.number().int().nullable(),
    color: z.string().nullable(),
    mileageUnit: z.string().describe(`${MILEAGE_UNITS.join(' or ')}`),
    notes: z.string().nullable(),
    lastMileage: vehicleReading
      .nullable()
      .describe('The newest mileage reading in the current unit; null when there is none'),
    lastEngineHours: vehicleReading
      .nullable()
      .describe('The newest engine-hours reading; null when there is none'),
    hasMileageReadings: z
      .boolean()
      .describe(
        'Whether the vehicle has mileage readings in any unit: changing its mileage unit then needs readings.lower and a reason. lastMileage is null after a unit change, though readings exist',
      ),
    archivedAt: z
      .number()
      .int()
      .nullable()
      .describe('When the vehicle was archived, in epoch milliseconds; null while active'),
    version: z.number().int().describe('The version to send back with a change'),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
  .meta({ id: 'Vehicle' });

export const vehicleListQuery = z.object({
  query: z
    .string()
    .max(VEHICLE_MAKE_MAX_LENGTH)
    .optional()
    .describe(
      `Finds vehicles with every word of it in their make and model, in any order and case; or, with ${VEHICLE_KEY_QUERY_MIN_LENGTH} letters and digits or more, vehicles whose VIN or registration number holds them, in any case, spacing and script`,
    ),
  clientId: ID.optional().describe("Lists only this client's vehicles"),
  archived: archivedQuery,
  ...pageQuery,
});

export const vehiclePage = z
  .object({
    items: z.array(vehicle).describe('The vehicles of this page, in make and model order'),
    nextCursor,
  })
  .meta({ id: 'VehiclePage' });

export const vehicleDuplicatesRequest = z
  .object({
    vin: z.string().trim().min(1).max(VEHICLE_VIN_MAX_LENGTH).describe('A VIN or frame number'),
    exceptVehicleId: ID.optional().describe('The vehicle being edited, which is no duplicate'),
  })
  .meta({ id: 'VehicleDuplicatesRequest' });

export const vehicleDuplicate = z
  .object({
    id: z.string(),
    title: z.string().describe('The make, model and year'),
    vin: z.string().nullable(),
    archived: z.boolean().describe('Whether it is in the archive'),
    clientName: z
      .string()
      .nullable()
      .describe("Its client's name; null for a caller without clients.read"),
  })
  .meta({ id: 'VehicleDuplicate' });

export const vehicleDuplicates = z
  .object({
    matches: z
      .array(vehicleDuplicate)
      .describe('The vehicles, active or archived, with the same VIN or frame number'),
  })
  .meta({ id: 'VehicleDuplicates' });

export const addReadingRequest = z
  .object({
    type: z.enum(READING_TYPES).describe('Mileage or engine hours: separate histories'),
    value: z
      .number()
      .int()
      .min(0)
      .max(READING_VALUE_MAX)
      .describe(
        "Mileage in whole units of the vehicle's mileage unit; engine hours in tenths of an hour",
      ),
    takenOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .describe(
        `The date of the reading, YYYY-MM-DD: from ${VEHICLE_YEAR_MIN}-01-01 to today in the workshop's time zone`,
      ),
    reason: z
      .string()
      .trim()
      .max(READING_REASON_MAX_LENGTH)
      .optional()
      .describe(
        'Why the reading is lower than the one before it, or higher than the one after it: needed then, with readings.lower. A blank one is none: REASON_REQUIRED',
      ),
    workOrderId: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe(
        'The work order the reading is entered with: an open order of this vehicle that the caller sees, or WORK_ORDER_NOT_FOUND. Leave it out for a reading entered by hand',
      ),
  })
  .meta({ id: 'AddReadingRequest' });

export const readingHistory = z
  .object({
    readings: z
      .array(vehicleReading)
      .describe(
        'Every reading of the vehicle, newest first: by date, and by entry within a date, each with its unit',
      ),
  })
  .meta({ id: 'ReadingHistory' });

export const vehicleParams = z.object({ vehicleId: ID });

export type CreateVehicleRequest = z.infer<typeof createVehicleRequest>;
export type UpdateVehicleRequest = z.infer<typeof updateVehicleRequest>;
export type VehicleReading = z.infer<typeof vehicleReading>;
export type Vehicle = z.infer<typeof vehicle>;
export type VehicleListQuery = z.infer<typeof vehicleListQuery>;
export type VehiclePage = z.infer<typeof vehiclePage>;
export type VehicleDuplicatesRequest = z.infer<typeof vehicleDuplicatesRequest>;
export type VehicleDuplicate = z.infer<typeof vehicleDuplicate>;
export type VehicleDuplicates = z.infer<typeof vehicleDuplicates>;
export type AddReadingRequest = z.infer<typeof addReadingRequest>;
export type ReadingHistory = z.infer<typeof readingHistory>;
