import {
  lineCount,
  normalizeLineBreaks,
  PRINT_DETAILS_MAX_LENGTH,
  PRINT_DETAILS_MAX_LINES,
} from '@motoservice/domain';
import { z } from 'zod';

// The workshop's own settings for its owner (docs/modules/work-orders.md, decision 9): so far its
// print details, which the printed documents carry under its name. Named WorkshopSettings, since
// the setup request has a workshop object of its own, which the Kotlin client calls Workshop.

export const workshopSettings = z
  .object({
    name: z.string(),
    printDetails: z
      .string()
      .nullable()
      .describe('Such as the address, phone and legal details; null when there are none'),
    version: z.number().int().describe('The version to send back with a change'),
  })
  .meta({ id: 'WorkshopSettings' });

export const updateWorkshopSettingsRequest = z
  .object({
    version: z
      .number()
      .int()
      .describe('The version of the workshop as the client read it: an older one gets CONFLICT'),
    printDetails: z
      .string()
      // Each line break as \n before the limits count the text: \r\n prints as one character,
      // so it counts as one, and the workshop keeps it so.
      .overwrite(normalizeLineBreaks)
      .trim()
      .max(PRINT_DETAILS_MAX_LENGTH)
      .refine((text) => lineCount(text) <= PRINT_DETAILS_MAX_LINES, {
        message: `At most ${PRINT_DETAILS_MAX_LINES} lines`,
      })
      .nullable()
      .optional()
      .describe(
        `At most ${PRINT_DETAILS_MAX_LENGTH} characters on at most ${PRINT_DETAILS_MAX_LINES} lines. An empty string or null clears them; leave them out to keep them as they are.`,
      ),
  })
  .meta({ id: 'UpdateWorkshopSettingsRequest' });

export type WorkshopSettings = z.infer<typeof workshopSettings>;
export type UpdateWorkshopSettingsRequest = z.infer<typeof updateWorkshopSettingsRequest>;
