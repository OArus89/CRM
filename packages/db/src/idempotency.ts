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
  const requestHash = hashOf(posting);
  return transaction<T>(db, () => {
    const stored = storedFor<T>(db, posting, requestHash);
    if (stored !== undefined) return stored.result;
    const result = post();
    ormOf(db)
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

/**
 * The result stored for POSTING's Idempotency-Key, as a retry would get it from postOnce, in
 * `result`; undefined when no posting with the key went through. A key used for another request or
 * operation, or by another device, throws IdempotencyKeyReusedError, as postOnce does. For a use
 * case that must tell a retry apart before work that can't run in a transaction, such as checking a
 * password: postOnce still has the last word, since two requests with one key may run at once.
 */
export function postedResult<T>(
  db: Sqlite,
  posting: Posting,
): { readonly result: NotAPromise<T> } | undefined {
  return storedFor<T>(db, posting, hashOf(posting));
}

/** The SHA-256 of POSTING's request, as `operations` keeps it. */
function hashOf(posting: Posting): string {
  return createHash('sha256').update(canonicalJson(posting.request)).digest('hex');
}

/** What is stored for POSTING's key, whose request hashes to REQUEST_HASH (postedResult). */
function storedFor<T>(
  db: Sqlite,
  posting: Posting,
  requestHash: string,
): { readonly result: NotAPromise<T> } | undefined {
  const stored = ormOf(db)
    .select()
    .from(operations)
    .where(and(eq(operations.workshopId, posting.workshopId), eq(operations.key, posting.key)))
    .get();
  if (stored === undefined) return undefined;
  if (
    stored.operation !== posting.operation ||
    stored.requestHash !== requestHash ||
    stored.deviceId !== posting.deviceId
  ) {
    throw new IdempotencyKeyReusedError(
      `Idempotency-Key ${posting.key} was used for another request, or by another device`,
    );
  }
  return { result: JSON.parse(stored.result) as NotAPromise<T> };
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
