import { describe, expect, it } from 'vitest';
import { refusals } from './refusals.ts';

type Refusal = { readonly kind: 'not-found' } | { readonly kind: 'too-late'; readonly at: number };

const { refuse, outcomeOf, outcomeOfAsync } = refusals<Refusal>();

describe('refusals', () => {
  it('give what the work returns, or the refusal it threw', () => {
    expect(outcomeOf(() => 42)).toEqual({ kind: 'done', value: 42 });
    expect(outcomeOf(() => refuse({ kind: 'too-late', at: 7 }))).toEqual({
      kind: 'too-late',
      at: 7,
    });
  });

  it('let any other error through', () => {
    expect(() =>
      outcomeOf(() => {
        throw new TypeError('A bug');
      }),
    ).toThrow(TypeError);
  });

  it('give the same of work that awaits first, and let any other error through', async () => {
    const later = <T>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), 1));

    expect(await outcomeOfAsync(() => later(42))).toEqual({ kind: 'done', value: 42 });
    expect(
      await outcomeOfAsync(async () => refuse({ kind: 'too-late', at: await later(7) })),
    ).toEqual({ kind: 'too-late', at: 7 });
    await expect(
      outcomeOfAsync(async () => {
        await later(0);
        throw new TypeError('A bug');
      }),
    ).rejects.toThrow(TypeError);
  });

  it("let another module's refusal through as an error, never as one of their own", () => {
    const other = refusals<{ readonly kind: 'not-found' }>();

    expect(() => outcomeOf(() => other.refuse({ kind: 'not-found' }))).toThrow(
      'Refused: not-found',
    );
    expect(() => other.outcomeOf(() => refuse({ kind: 'not-found' }))).toThrow(
      'Refused: not-found',
    );
  });
});
