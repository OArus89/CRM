import { PAGE_LIMIT_DEFAULT } from '@motoservice/contracts';
import { createHash } from 'node:crypto';
import { ApiError } from './errors.ts';

/**
 * Where a page of a paged list ends (architecture §11, Paged lists): the last row's sort key,
 * such as a client's name_key, and its id, which breaks ties. The next page starts after it:
 * `WHERE (sort_key, id) > (?, ?) ORDER BY sort_key, id`.
 */
export interface PageCursor {
  readonly key: string;
  readonly id: string;
}

/** A page of a list, as the routes answer it. */
export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

/** How many rows a page holds: the client's limit, or the default. */
export function pageLimit(limit: number | undefined): number {
  return limit ?? PAGE_LIMIT_DEFAULT;
}

/**
 * The cursor a client sends back for the page after CURSOR. It is opaque to clients: base64url
 * JSON, with a digest of the FILTERS it was made for, so that a cursor sent with other filters is
 * refused rather than read as if it fit them. Give the FILTERS the list's name too, such as
 * `{ list: 'clients', query, archived }`, so that one list never reads another's cursor.
 */
export function encodeCursor(cursor: PageCursor, filters: unknown): string {
  return Buffer.from(
    JSON.stringify({ k: cursor.key, i: cursor.id, f: digestOf(filters) }),
    'utf8',
  ).toString('base64url');
}

/**
 * Where the page a client asks for starts, read from the CURSOR it sent with FILTERS; undefined
 * for the first page. A cursor that is malformed, or was made for other filters, is BAD_REQUEST:
 * the client starts again from the first page.
 */
export function decodeCursor(cursor: string | undefined, filters: unknown): PageCursor | undefined {
  if (cursor === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw badCursor();
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('k' in parsed) ||
    !('i' in parsed) ||
    !('f' in parsed) ||
    typeof parsed.k !== 'string' ||
    typeof parsed.i !== 'string' ||
    parsed.f !== digestOf(filters)
  ) {
    throw badCursor();
  }
  return { key: parsed.k, id: parsed.i };
}

/**
 * A page of ROWS, read with one row more than LIMIT asks for: the extra row, if there is one, says
 * that another page follows, and is left out.
 */
export function pageOf<T>(
  rows: readonly T[],
  limit: number,
  cursorOf: (row: T) => PageCursor,
  filters: unknown,
): Page<T> {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > limit && last !== undefined ? encodeCursor(cursorOf(last), filters) : null,
  };
}

function badCursor(): ApiError {
  return new ApiError(
    'BAD_REQUEST',
    400,
    'The cursor is not one this list gave for these filters: read the first page again',
  );
}

/** A short digest of FILTERS, the same whatever the order of their keys. */
function digestOf(filters: unknown): string {
  return createHash('sha256').update(stableJson(filters)).digest('base64url').slice(0, 16);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
