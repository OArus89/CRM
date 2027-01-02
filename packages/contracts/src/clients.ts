import { z } from 'zod';
import { archivedQuery, nextCursor, pageQuery } from './common.ts';

/** What a client is: a person or an organization (spec §9.2). */
export const CLIENT_TYPES = ['individual', 'organization'] as const;

export const CLIENT_NAME_MAX_LENGTH = 200;
export const CLIENT_PHONE_MAX_LENGTH = 100;
export const CLIENT_EMAIL_MAX_LENGTH = 100;
/** The longest free text a client holds: other contacts, the address and notes. */
export const CLIENT_TEXT_MAX_LENGTH = 2000;

const ID = z.string().min(1).max(64);

/** Text, one @, text: checked loosely, since the server sends no mail. Empty is no email. */
const EMAIL = /^(?:[^\s@]+@[^\s@]+)?$/;

const CLEARS = 'An empty string or null clears it. In an edit, leave it out to keep it as it is.';

/** The fields a client is created with, and an edit may change (docs/modules/clients.md). */
const clientFields = {
  type: z.enum(CLIENT_TYPES).describe('A person or an organization'),
  name: z
    .string()
    .trim()
    .min(1)
    .max(CLIENT_NAME_MAX_LENGTH)
    .describe("A person's full name or an organization's name: the one field a client needs"),
  phone: z
    .string()
    .trim()
    .max(CLIENT_PHONE_MAX_LENGTH)
    .nullable()
    .optional()
    .describe(`The main phone, as typed. ${CLEARS}`),
  contacts: z
    .string()
    .max(CLIENT_TEXT_MAX_LENGTH)
    .nullable()
    .optional()
    .describe(`Other phones, messengers or a contact person, as free text. ${CLEARS}`),
  email: z
    .string()
    .trim()
    .max(CLIENT_EMAIL_MAX_LENGTH)
    .regex(EMAIL)
    .nullable()
    .optional()
    .describe(`An email address. ${CLEARS}`),
  address: z.string().max(CLIENT_TEXT_MAX_LENGTH).nullable().optional().describe(CLEARS),
  notes: z.string().max(CLIENT_TEXT_MAX_LENGTH).nullable().optional().describe(CLEARS),
};

const confirmDuplicate = z
  .boolean()
  .optional()
  .describe(
    'Save even though the server finds a possible duplicate, as the user chose after the duplicate check. Without it, a possible duplicate gets POSSIBLE_DUPLICATE, and nothing is saved.',
  );

export const createClientRequest = z
  .object({ ...clientFields, confirmDuplicate })
  .meta({ id: 'CreateClientRequest' });

export const updateClientRequest = z
  .object({
    version: z
      .number()
      .int()
      .describe('The version of the client as the client read it: an older one gets CONFLICT'),
    type: clientFields.type.optional(),
    name: clientFields.name.optional(),
    phone: clientFields.phone,
    contacts: clientFields.contacts,
    email: clientFields.email,
    address: clientFields.address,
    notes: clientFields.notes,
    confirmDuplicate,
  })
  .meta({ id: 'UpdateClientRequest' });

export const client = z
  .object({
    id: z.string(),
    type: z.string().describe(`${CLIENT_TYPES.join(' or ')}`),
    name: z.string(),
    phone: z.string().nullable(),
    contacts: z.string().nullable(),
    email: z.string().nullable(),
    address: z.string().nullable(),
    notes: z.string().nullable(),
    vehicleCount: z.number().int().describe('How many active vehicles the client has'),
    archivedAt: z
      .number()
      .int()
      .nullable()
      .describe('When the client was archived, in epoch milliseconds; null while active'),
    version: z.number().int().describe('The version to send back with a change'),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
  .meta({ id: 'Client' });

export const clientListQuery = z.object({
  query: z
    .string()
    .max(CLIENT_NAME_MAX_LENGTH)
    .optional()
    .describe(
      'Finds clients with every word of it in their name, in any order and case, with the Cyrillic letter io read as ie; or, with 3 digits or more, clients whose phone holds those digits',
    ),
  archived: archivedQuery,
  ...pageQuery,
});

export const clientPage = z
  .object({
    items: z.array(client).describe('The clients of this page, in name order'),
    nextCursor,
  })
  .meta({ id: 'ClientPage' });

export const clientDuplicatesRequest = z
  .object({
    name: z
      .string()
      .trim()
      .max(CLIENT_NAME_MAX_LENGTH)
      .optional()
      .describe('A name to look for: an edit sends it only if it changed the name'),
    phone: z
      .string()
      .trim()
      .max(CLIENT_PHONE_MAX_LENGTH)
      .optional()
      .describe('A phone to look for: an edit sends it only if it changed the phone'),
    exceptClientId: ID.optional().describe('The client being edited, which is no duplicate'),
  })
  .meta({ id: 'ClientDuplicatesRequest' });

export const clientDuplicate = z
  .object({
    id: z.string(),
    name: z.string(),
    phone: z.string().nullable(),
    archived: z.boolean().describe('Whether it is in the archive, from which it can be restored'),
  })
  .meta({ id: 'ClientDuplicate' });

export const clientDuplicates = z
  .object({
    matches: z
      .array(clientDuplicate)
      .describe('The clients, active or archived, with the same name or the same phone'),
  })
  .meta({ id: 'ClientDuplicates' });

export const clientParams = z.object({ clientId: ID });

export type CreateClientRequest = z.infer<typeof createClientRequest>;
export type UpdateClientRequest = z.infer<typeof updateClientRequest>;
export type Client = z.infer<typeof client>;
export type ClientListQuery = z.infer<typeof clientListQuery>;
export type ClientPage = z.infer<typeof clientPage>;
export type ClientDuplicatesRequest = z.infer<typeof clientDuplicatesRequest>;
export type ClientDuplicate = z.infer<typeof clientDuplicate>;
export type ClientDuplicates = z.infer<typeof clientDuplicates>;
