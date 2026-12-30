/**
 * Slows down password guessing (architecture §10, Login is rate-limited): after LIMIT failed
 * sign-ins within WINDOW_MS for a key, such as a device or an address, the key is refused until
 * the oldest of them is WINDOW_MS old. A success clears nothing, so that a valid account can't
 * cover for guesses at others. The count lives in memory: a restart forgets it.
 */
export class SignInThrottle {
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

  /** Counts a failed sign-in against each of KEYS. */
  fail(keys: readonly string[], now: number): void {
    for (const key of keys) this.#failures.set(key, [...this.#recent(key, now), now]);
    // Forget keys whose failures have all aged out, so that the map doesn't grow without end.
    for (const [key] of this.#failures) {
      if (this.#recent(key, now).length === 0) this.#failures.delete(key);
    }
  }

  #recent(key: string, now: number): number[] {
    return (this.#failures.get(key) ?? []).filter((at) => now - at < this.#windowMs);
  }
}
