import { describe, expect, it, vi } from 'vitest';
import { recordAudit } from './audit.ts';
import type { Sqlite } from './database.ts';
import { IdempotencyKeyReusedError, postedResult, postOnce, type Posting } from './idempotency.ts';
import { migratedDatabase } from './test-support.ts';

/** A posting that leaves a trace to count: an audit entry. */
function payment(db: Sqlite, workshopId: string, amount: number): { paymentId: string } {
  const paymentId = `payment-${amount}`;
  recordAudit(db, {
    workshopId,
    at: 1,
    action: 'payment.registered',
    entityType: 'payment',
    entityId: paymentId,
    changes: { amount: [null, amount] },
  });
  return { paymentId };
}

const postings = (db: Sqlite): number =>
  (db.prepare('SELECT count(*) AS count FROM audit_log').get() as { count: number }).count;

function posting(
  workshopId: string,
  request: unknown,
  operation = 'register_payment',
  deviceId: string | null = 'device-1',
): Posting {
  return { workshopId, key: 'key-1', deviceId, operation, request, now: 1_798_632_000_000 };
}

describe('postOnce', () => {
  it('posts once, and gives a retry the first result without posting again', () => {
    const { db, workshopId } = migratedDatabase();
    const post = vi.fn(() => payment(db, workshopId, 150_000));

    const first = postOnce(db, posting(workshopId, { amount: 150_000, method: 'cash' }), post);
    const retry = postOnce(db, posting(workshopId, { method: 'cash', amount: 150_000 }), post);

    expect(first).toEqual({ paymentId: 'payment-150000' });
    expect(retry).toEqual(first);
    expect(post).toHaveBeenCalledTimes(1);
    expect(postings(db)).toBe(1);
  });

  it('refuses a key sent again with another request, or for another operation', () => {
    const { db, workshopId } = migratedDatabase();
    postOnce(db, posting(workshopId, { amount: 150_000 }), () => payment(db, workshopId, 150_000));

    expect(() =>
      postOnce(db, posting(workshopId, { amount: 200_000 }), () =>
        payment(db, workshopId, 200_000),
      ),
    ).toThrow(IdempotencyKeyReusedError);
    expect(() =>
      postOnce(db, posting(workshopId, { amount: 150_000 }, 'post_sale'), () =>
        payment(db, workshopId, 150_000),
      ),
    ).toThrow(IdempotencyKeyReusedError);
    expect(postings(db)).toBe(1);
  });

  it("refuses another device's key, even with the same request", () => {
    const { db, workshopId } = migratedDatabase();
    const request = { amount: 150_000 };
    postOnce(db, posting(workshopId, request), () => payment(db, workshopId, 150_000));

    for (const deviceId of ['device-2', null]) {
      expect(() =>
        postOnce(db, posting(workshopId, request, 'register_payment', deviceId), () =>
          payment(db, workshopId, 150_000),
        ),
      ).toThrow(IdempotencyKeyReusedError);
    }
    expect(postings(db)).toBe(1);
  });

  it('stores nothing for a posting that fails, so that a retry posts', () => {
    const { db, workshopId } = migratedDatabase();
    const request = posting(workshopId, { amount: 150_000 });

    expect(() =>
      postOnce(db, request, () => {
        payment(db, workshopId, 150_000);
        throw new Error('Insufficient stock');
      }),
    ).toThrow('Insufficient stock');
    expect(postings(db)).toBe(0);

    expect(postOnce(db, request, () => payment(db, workshopId, 150_000))).toEqual({
      paymentId: 'payment-150000',
    });
    expect(postings(db)).toBe(1);
  });

  it('tells a retry apart before it posts, as postOnce would answer it', () => {
    const { db, workshopId } = migratedDatabase();
    const request = posting(workshopId, { amount: 150_000 });

    expect(postedResult(db, request)).toBeUndefined();
    postOnce(db, request, () => payment(db, workshopId, 150_000));

    expect(postedResult(db, request)).toEqual({ result: { paymentId: 'payment-150000' } });
    expect(() => postedResult(db, posting(workshopId, { amount: 1 }))).toThrow(
      IdempotencyKeyReusedError,
    );
    expect(() =>
      postedResult(db, posting(workshopId, { amount: 150_000 }, 'register_payment', 'device-2')),
    ).toThrow(IdempotencyKeyReusedError);
    expect(postings(db)).toBe(1);
  });

  it("keeps each workshop's keys apart", () => {
    const { db, workshopId } = migratedDatabase();
    const other = '0194b3a0-0000-7000-8000-000000000002';
    db.prepare(
      "INSERT INTO workshops (id, name, timezone, currency, created_at, updated_at) VALUES (?, 'Other', 'Europe/Moscow', 'RUB', 0, 0)",
    ).run(other);

    postOnce(db, posting(workshopId, { amount: 1 }), () => payment(db, workshopId, 1));
    postOnce(db, posting(other, { amount: 1 }), () => payment(db, other, 1));

    expect(postings(db)).toBe(2);
  });
});
