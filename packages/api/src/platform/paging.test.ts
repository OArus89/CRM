import { describe, expect, it } from 'vitest';
import { ApiError } from './errors.ts';
import { decodeCursor, encodeCursor, pageLimit, pageOf } from './paging.ts';

const FILTERS = { query: 'honda', archived: false };

describe('paged lists', () => {
  it('give the default limit unless the client asks for another', () => {
    expect(pageLimit(undefined)).toBe(50);
    expect(pageLimit(10)).toBe(10);
  });

  it('read back the cursor they gave, with the same filters in any order', () => {
    const cursor = encodeCursor({ key: 'honda cb500x', id: '01J' }, FILTERS);

    expect(decodeCursor(cursor, { archived: false, query: 'honda' })).toEqual({
      key: 'honda cb500x',
      id: '01J',
    });
    expect(decodeCursor(undefined, FILTERS)).toBeUndefined();
  });

  it('refuse a cursor made for other filters, or no cursor of theirs at all', () => {
    const cursor = encodeCursor({ key: 'a', id: '1' }, FILTERS);

    for (const [sent, filters] of [
      [cursor, { ...FILTERS, query: 'yamaha' }],
      [cursor, { ...FILTERS, archived: true }],
      ['not a cursor', FILTERS],
      [Buffer.from('{"k":1,"i":"1","f":"x"}').toString('base64url'), FILTERS],
    ] as const) {
      expect(() => decodeCursor(sent, filters)).toThrow(ApiError);
      try {
        decodeCursor(sent, filters);
      } catch (error) {
        expect(error).toMatchObject({ code: 'BAD_REQUEST', statusCode: 400 });
      }
    }
  });

  it('give a next cursor only when a row beyond the page was read', () => {
    const rows = [
      { key: 'a', id: '1' },
      { key: 'b', id: '2' },
      { key: 'c', id: '3' },
    ];

    const first = pageOf(rows, 2, (row) => row, FILTERS);
    const last = pageOf(rows.slice(2), 2, (row) => row, FILTERS);

    expect(first.items).toEqual(rows.slice(0, 2));
    expect(decodeCursor(first.nextCursor ?? undefined, FILTERS)).toEqual({ key: 'b', id: '2' });
    expect(last).toEqual({ items: [rows[2]], nextCursor: null });
  });
});
