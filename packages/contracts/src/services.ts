import {
  SERVICE_CATEGORY_MAX_LENGTH,
  SERVICE_DESCRIPTION_MAX_LENGTH,
  SERVICE_NAME_MAX_LENGTH,
  SERVICE_PRICE_MAX,
  SERVICE_UNITS,
} from '@motoservice/domain';
import { z } from 'zod';
import { archivedQuery, nextCursor, pageQuery } from './common.ts';

const ID = z.string().min(1).max(64);

const CLEARS = 'An empty string or null clears it. In an edit, leave it out to keep it as it is.';

/** The fields a service is created with, and an edit may change (docs/modules/services.md). */
const serviceFields = {
  name: z
    .string()
    .trim()
    .min(1)
    .max(SERVICE_NAME_MAX_LENGTH)
    .describe(
      'The name, on one line. Two active services in one category never have the same name, whatever its case and spacing: SERVICE_NAME_TAKEN',
    ),
  category: z
    .string()
    .trim()
    .max(SERVICE_CATEGORY_MAX_LENGTH)
    .nullable()
    .optional()
    .describe(
      `Free text on one line, such as a kind of work. When another service, active or archived, has the same category in another case or spacing, the category keeps that service's spelling. ${CLEARS}`,
    ),
  description: z
    .string()
    .max(SERVICE_DESCRIPTION_MAX_LENGTH)
    .nullable()
    .optional()
    .describe(CLEARS),
  price: z
    .number()
    .int()
    .min(0)
    .max(SERVICE_PRICE_MAX)
    .describe(
      `The base price, in minor units of the workshop's currency (kopecks for RUB): a whole number from 0 to ${SERVICE_PRICE_MAX}. A work order line copies it and may change it. 0 means the price is agreed for each order, on its line`,
    ),
  unit: z
    .enum(SERVICE_UNITS)
    .describe(
      'What the price is for: the job as a whole (service), an hour of work (hour), each item (piece) or each set (set). A later release may add units',
    ),
};

export const createServiceRequest = z.object(serviceFields).meta({ id: 'CreateServiceRequest' });

export const updateServiceRequest = z
  .object({
    version: z
      .number()
      .int()
      .describe('The version of the service as the client read it: an older one gets CONFLICT'),
    name: serviceFields.name.optional(),
    category: serviceFields.category,
    description: serviceFields.description,
    price: serviceFields.price.optional(),
    unit: serviceFields.unit.optional(),
  })
  .meta({ id: 'UpdateServiceRequest' });

export const service = z
  .object({
    id: z.string(),
    name: z.string().describe('On one line, as the server keeps it: without what shows as nothing'),
    category: z
      .string()
      .nullable()
      .describe('The spelling all the services of the category share; null when it has none'),
    description: z.string().nullable().describe('Null when the service has none'),
    price: z
      .number()
      .int()
      .describe(
        "The base price, in minor units of the workshop's currency, which the session's workshop.currency names. 0 means the price is agreed for each order, on its line",
      ),
    unit: z
      .string()
      .describe(
        `Such as ${SERVICE_UNITS.join(', ')}. A client shows a unit it doesn't know as a unit in general`,
      ),
    archivedAt: z
      .number()
      .int()
      .nullable()
      .describe('When the service was archived, in epoch milliseconds; null while active'),
    version: z.number().int().describe('The version to send back with a change'),
    createdAt: z.number().int().describe('When the service was added, in epoch milliseconds'),
    updatedAt: z.number().int().describe('When it last changed, in epoch milliseconds'),
  })
  .meta({ id: 'Service' });

export const serviceListQuery = z.object({
  query: z
    .string()
    .max(SERVICE_NAME_MAX_LENGTH)
    .optional()
    .describe(
      'Finds services with every word of it in their name or their category, in any order and case, with the Cyrillic letter io read as ie',
    ),
  category: z
    .string()
    .trim()
    .min(1)
    .max(SERVICE_CATEGORY_MAX_LENGTH)
    .optional()
    .describe(
      'Lists only the services of this category, in any case and spacing. A blank one is VALIDATION_FAILED: leave it out to list every category, and the services without one',
    ),
  archived: archivedQuery,
  ...pageQuery,
});

export const servicePage = z
  .object({
    items: z.array(service).describe('The services of this page, in name order'),
    nextCursor,
  })
  .meta({ id: 'ServicePage' });

export const serviceCategories = z
  .object({
    categories: z
      .array(z.string())
      .describe(
        'Each category of the active services once, as they spell it, in name order: for the filter of the list, and for a form to suggest',
      ),
  })
  .meta({ id: 'ServiceCategories' });

export const serviceParams = z.object({ serviceId: ID });

export type CreateServiceRequest = z.infer<typeof createServiceRequest>;
export type UpdateServiceRequest = z.infer<typeof updateServiceRequest>;
export type Service = z.infer<typeof service>;
export type ServiceListQuery = z.infer<typeof serviceListQuery>;
export type ServicePage = z.infer<typeof servicePage>;
export type ServiceCategories = z.infer<typeof serviceCategories>;
