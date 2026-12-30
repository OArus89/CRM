import { and, eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { Sqlite } from './database.ts';
import { ormOf } from './orm.ts';
import { operations } from './schema.ts';
import { transaction, type NotAPromise } from './transaction.ts';

/**
 * An Idempotency-Key sent again with another operation or another request, or by another device.
 * That is a bug in a client, which gets this error, never the result of a posting it didn't ask
 * for.
 */
export class IdempotencyKeyReusedError extends Error {
  override readonly name = 'IdempotencyKeyReusedError';
}

export interface Posting {
  readonly workshopId: string;
  /** The Idempotency-Key the client sent. */
  readonly key: string;
  /** The paired device the request came from, or null if it didn't come from one. */
  readonly deviceId: string | null;
  /** The use case, such as post_sale. */
  readonly operation: string;
  /** The request as the use case validated it: a retry must repeat it exactly. */
  readonly request: unknown;
  /** The server's time. */
  readonly now: number;
}

/**
 * Posts once per Idempotency-Key (CLAUDE.md, Server operations; spec §15, case 5). In one
 * transaction, it returns the result stored for the key, or runs `post` and stores what it
 * returns. So a retry, such as from the app's upload queue, gets the first result, and nothing is
 * posted twice. A retry gets the result back from JSON, so it must be plain data.
 */
export function postOnce<T>(db: Sqlite, posting: Posting, post: () => NotAPromise<T>): T {
  const orm = ormOf(db);
  const requestHash = createHash('sha256').update(canonicalJson(posting.request)).digest('hex');
  return transaction<T>(db, () => {
    const stored = orm
      .select()
      .from(operations)
      .where(and(eq(operations.workshopId, posting.workshopId), eq(operations.key, posting.key)))
      .get();
    if (stored !== undefined) {
      if (
        stored.operation !== posting.operation ||
        stored.requestHash !== requestHash ||
        stored.deviceId !== posting.deviceId
      ) {
        throw new IdempotencyKeyReusedError(
          `Idempotency-Key ${posting.key} was used for another request, or by another device`,
        );
      }
      return JSON.parse(stored.result) as NotAPromise<T>;
    }
    const result = post();
    orm
      .insert(operations)
      .values({
        workshopId: posting.workshopId,
        key: posting.key,
        deviceId: posting.deviceId,
        operation: posting.operation,
        requestHash,
        result: JSON.stringify(result) ?? 'null',
        createdAt: posting.now,
      })
      .run();
    return result;
  });
}

/** JSON with every object's keys in order, so that the same request always hashes the same. */
function canonicalJson(value: unknown): string {
  return (
    JSON.stringify(value, (_key, inner: unknown) =>
      inner !== null && typeof inner === 'object' && !Array.isArray(inner)
        ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : inner,
    ) ?? 'null'
  );
}
