import { ormOf, schema, type Sqlite } from '@motoservice/db';
import { and, eq } from 'drizzle-orm';
import type { Caller } from './caller.ts';
import { verifyPassword } from './secrets.ts';
import { GuessThrottle } from './throttle.ts';

/** Wrong passwords a user may give within WINDOW_MS before they must wait. */
const USER_LIMIT = 5;
/**
 * Wrong passwords a device may take within WINDOW_MS, whoever gives them, before everyone on it
 * must wait: more than one user's, so that anyone signed in on a shared PC can't spend the owner's
 * confirmations there with their own wrong tries.
 */
const DEVICE_LIMIT = 20;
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
 * after five wrong ones in a quarter of an hour for the user, or twenty for the device, whoever
 * gives them there, the next waits until enough are a quarter of an hour old. The API makes one,
 * which every module uses. The counts live in memory: a restart forgets them, as it forgets the
 * sign-in's.
 */
export class OwnPasswordLimit {
  readonly #users = new GuessThrottle(USER_LIMIT, WINDOW_MS);
  readonly #devices = new GuessThrottle(DEVICE_LIMIT, WINDOW_MS);

  /** Checks PASSWORD against CALLER's own, as the database holds it now, unless the limit holds. */
  async check(
    db: Sqlite,
    caller: Caller,
    password: string,
    now: number,
  ): Promise<OwnPasswordCheck> {
    const user = [caller.user.id];
    const device = [caller.device.id];
    const wait = Math.max(this.#users.blockedFor(user, now), this.#devices.blockedFor(device, now));
    if (wait > 0) return { kind: 'limited', retryAfterMs: wait };
    // Counted as wrong until it proves right, so that checks made at once count too.
    const attempts = [this.#users.begin(user, now), this.#devices.begin(device, now)];
    const hash = ormOf(db)
      .select({ passwordHash: schema.users.passwordHash })
      .from(schema.users)
      .where(
        and(eq(schema.users.workshopId, caller.workshopId), eq(schema.users.id, caller.user.id)),
      )
      .get()?.passwordHash;
    if (hash === undefined || !(await verifyPassword(password, hash))) return { kind: 'wrong' };
    for (const attempt of attempts) attempt.succeeded();
    return { kind: 'right', hash };
  }
}

/** The Retry-After header's value, in whole seconds, for a wait of WAIT_MS. */
export function retryAfterSeconds(waitMs: number): string {
  return String(Math.ceil(waitMs / 1000));
}
