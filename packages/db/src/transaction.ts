import type { Sqlite } from './database.ts';

/** Refuses, at compile time, a function that returns a promise. */
export type NotAPromise<T> = T extends PromiseLike<unknown> ? never : T;

/**
 * Runs `work` in one transaction, which commits when `work` returns and rolls back when it throws
 * (CLAUDE.md, Server operations). It starts with `BEGIN IMMEDIATE`, so it takes the write lock at
 * once and never fails halfway through for want of it.
 *
 * `work` must not await: what runs after an `await` would run after the commit, outside the
 * transaction. Do file IO and other async work before or after it. The type refuses an async
 * function. One that gets through anyway is refused with an error, and what it did before its
 * first `await` is rolled back; what it does after that can't be stopped, and isn't in any
 * transaction.
 */
export function transaction<T>(db: Sqlite, work: () => NotAPromise<T>): T {
  return db
    .transaction((): T => {
      const result = work();
      if (isThenable(result)) {
        // The error below reports the bug. The promise's own failure, left unhandled, would stop
        // the process.
        Promise.resolve(result).catch(() => undefined);
        throw new TypeError('A transaction must not await: do async work before or after it');
      }
      return result;
    })
    .immediate();
}

function isThenable(value: unknown): boolean {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}
