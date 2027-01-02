import { ormOf, schema, type Sqlite } from '@motoservice/db';
import { and, eq } from 'drizzle-orm';
import type { Caller } from './caller.ts';
import { verifyPassword } from './secrets.ts';
import { GuessThrottle } from './throttle.ts';

/** Wrong passwords a user, or a device, may give within WINDOW_MS before it must wait. */
const LIMIT = 5;
const WINDOW_MS = 15 * 60_000;

/** What came of checking a password against the caller's own. */
export type OwnPasswordCheck =
  /** It is theirs: HASH is the stored hash it matched, for the use case to find unchanged. */
  | { readonly kind: 'right'; readonly hash: string }
  | { readonly kind: 'wrong' }
  /** Too many wrong ones: the next check is taken in RETRY_AFTER_MS. */
  | { readonly kind: 'limited'; readonly retryAfterMs: number };

/**
 * The one limit on guesses of a signed-in user's own password (docs/modules/users.md, Passwords),
 * shared by changing it, confirming a change to the owners (decision 4) and confirming a restore:
 * after five wrong ones in a quarter of an hour, for the user or for the device, the next waits
 * until the oldest is a quarter of an hour old. The API makes one, which every module uses. The
 * count lives in memory: a restart forgets it, as it forgets the sign-in's.
 */
export class OwnPasswordLimit {
  readonly #throttle = new GuessThrottle(LIMIT, WINDOW_MS);

  /** Checks PASSWORD against CALLER's own, as the database holds it now, unless the limit holds. */
  async check(
    db: Sqlite,
    caller: Caller,
    password: string,
    now: number,
  ): Promise<OwnPasswordCheck> {
    const keys = [`user:${caller.user.id}`, `device:${caller.device.id}`];
    const wait = this.#throttle.blockedFor(keys, now);
    if (wait > 0) return { kind: 'limited', retryAfterMs: wait };
    // Counted as wrong until it proves right, so that checks made at once count too.
    const attempt = this.#throttle.begin(keys, now);
    const hash = ormOf(db)
      .select({ passwordHash: schema.users.passwordHash })
      .from(schema.users)
      .where(
        and(eq(schema.users.workshopId, caller.workshopId), eq(schema.users.id, caller.user.id)),
      )
      .get()?.passwordHash;
    if (hash === undefined || !(await verifyPassword(password, hash))) return { kind: 'wrong' };
    attempt.succeeded();
    return { kind: 'right', hash };
  }
}

/** The Retry-After header's value, in whole seconds, for a wait of WAIT_MS. */
export function retryAfterSeconds(waitMs: number): string {
  return String(Math.ceil(waitMs / 1000));
}
