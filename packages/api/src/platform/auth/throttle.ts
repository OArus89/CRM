/**
 * Slows down guessing (architecture §10, Login is rate-limited): of passwords at sign-in, and of
 * the setup code. After LIMIT failed attempts within WINDOW_MS for a key, such as a device or an
 * address, the key is refused until the oldest of them is WINDOW_MS old. An attempt counts as
 * failed from its start until it succeeds, so that attempts made all at once can't get past the
 * limit while they are checked. A success takes back only its own attempt, so that a valid account
 * can't cover for guesses at others. The count lives in memory: a restart forgets it.
 */
export class GuessThrottle {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #failures = new Map<string, number[]>();

  constructor(limit: number, windowMs: number) {
    this.#limit = limit;
    this.#windowMs = windowMs;
  }

  /** How long until none of KEYS has used up its failures: 0 if none has now. */
  blockedFor(keys: readonly string[], now: number): number {
    let longest = 0;
    for (const key of keys) {
      const recent = this.#recent(key, now);
      // The failure that has to age out for the key to have one left.
      const pivot = recent[recent.length - this.#limit];
      if (pivot !== undefined) longest = Math.max(longest, pivot + this.#windowMs - now);
    }
    return longest;
  }

  /**
   * Counts an attempt against each of KEYS as failed, before its outcome is known. Call
   * `succeeded` on the result if it turns out to succeed.
   */
  begin(keys: readonly string[], now: number): { succeeded: () => void } {
    // Forget keys whose failures have all aged out, so that the map doesn't grow without end.
    for (const [key] of this.#failures) {
      if (this.#recent(key, now).length === 0) this.#failures.delete(key);
    }
    for (const key of keys) this.#failures.set(key, [...this.#recent(key, now), now]);
    return {
      succeeded: () => {
        for (const key of keys) {
          const failures = this.#failures.get(key) ?? [];
          const own = failures.lastIndexOf(now);
          if (own >= 0) failures.splice(own, 1);
        }
      },
    };
  }

  #recent(key: string, now: number): number[] {
    return (this.#failures.get(key) ?? []).filter((at) => now - at < this.#windowMs);
  }
}
