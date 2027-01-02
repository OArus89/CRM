/** What a use case did, or R: why it refused, which its route answers as an error. */
export type Outcome<T, R> = { readonly kind: 'done'; readonly value: T } | R;

/** How the use cases of a module refuse with R, and how they find out that they did. */
export interface Refusals<R extends { readonly kind: string }> {
  /**
   * Refuses, with REFUSAL. Thrown out of a transaction, or out of `postOnce`, it rolls back what
   * the use case did, and nothing is kept for its Idempotency-Key, so that a retry runs anew.
   */
  readonly refuse: (refusal: R) => never;
  /** What WORK returns, or the refusal it threw with `refuse`. */
  readonly outcomeOf: <T>(work: () => T) => Outcome<T, R>;
  /**
   * What the promise WORK returns settles to, or the refusal it threw with `refuse`: for a use case
   * that awaits, such as scrypt, before its transaction.
   */
  readonly outcomeOfAsync: <T>(work: () => Promise<T>) => Promise<Outcome<T, R>>;
}

/**
 * The `refuse` and `outcomeOf` of a module whose use cases refuse with R. Each module makes its
 * own: its `outcomeOf` catches only its own refusals, so that a refusal of another module, thrown
 * by code it calls, is never read as one of its own.
 */
export function refusals<R extends { readonly kind: string }>(): Refusals<R> {
  class Refused extends Error {
    override readonly name = 'Refused';
    readonly refusal: R;

    constructor(refusal: R) {
      super(`Refused: ${refusal.kind}`);
      this.refusal = refusal;
    }
  }
  // A guard, since instanceof alone would read the class of a generic function as refusals<any>'s.
  const isRefused = (error: unknown): error is Refused => error instanceof Refused;
  return {
    refuse: (refusal) => {
      throw new Refused(refusal);
    },
    outcomeOf: (work) => {
      try {
        return { kind: 'done', value: work() };
      } catch (error) {
        if (isRefused(error)) return error.refusal;
        throw error;
      }
    },
    outcomeOfAsync: async (work) => {
      try {
        return { kind: 'done', value: await work() };
      } catch (error) {
        if (isRefused(error)) return error.refusal;
        throw error;
      }
    },
  };
}
