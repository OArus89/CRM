import { z } from 'zod';

/**
 * The header that makes a posting safe to retry (CLAUDE.md, Server operations). Fastify gives
 * header names in lowercase.
 */
export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';

/**
 * The headers of a route that posts once per Idempotency-Key: a retry with the same key gets the
 * first answer, and nothing is posted twice. Other headers pass through.
 */
export const idempotencyHeaders = z.looseObject({
  [IDEMPOTENCY_KEY_HEADER]: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,100}$/)
    .describe(
      'A new key for each new posting, such as a UUID: 1 to 100 letters, digits, - and _. Send the same key again only to retry the same request, as after a lost answer: the retry gets the first answer, and nothing is posted twice. The same key with another request, or from another device, gets IDEMPOTENCY_KEY_REUSED.',
    ),
});

/** How many items a page of a list holds unless the client asks for another number. */
export const PAGE_LIMIT_DEFAULT = 50;

/** The most items a page of a list holds. */
export const PAGE_LIMIT_MAX = 200;

/** The query parameters of a paged list, beside its own filters. */
export const pageQuery = {
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(PAGE_LIMIT_MAX)
    .optional()
    .describe(`How many items the page holds: ${PAGE_LIMIT_DEFAULT} unless given`),
  cursor: z
    .string()
    .min(1)
    .max(1000)
    .optional()
    .describe(
      "The previous page's nextCursor, to read the page after it, with the same filters. A cursor sent with other filters gets BAD_REQUEST: start again from the first page.",
    ),
};

/** What a paged list's query parameters say about whether to list the archive. */
export const archivedQuery = z
  .enum(['true', 'false'])
  .optional()
  .describe('true lists the archive alone; false, the default, leaves it out');

/**
 * The cursor of the page after this one, which the client sends back as `cursor`; null on the last
 * page. It is opaque: the client never reads or builds one.
 */
export const nextCursor = z
  .string()
  .nullable()
  .describe("The next page's cursor, to send back as cursor; null on the last page");

/** The version of a record as the client read it, for a change that carries nothing else. */
export const versionRequest = z
  .object({
    version: z
      .number()
      .int()
      .describe(
        'The version of the record as the client read it: an older one gets CONFLICT, and changes nothing',
      ),
  })
  .meta({ id: 'VersionRequest' });

export type VersionRequest = z.infer<typeof versionRequest>;
