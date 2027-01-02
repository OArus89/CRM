import { useState } from 'react';

/** What a list's infinite query says of its rows, as far as the list needs it. */
export interface RowsQuery {
  readonly isPlaceholderData: boolean;
  readonly isFetching: boolean;
  readonly isFetchingNextPage: boolean;
  readonly isRefetchError: boolean;
  readonly errorUpdateCount: number;
}

/**
 * How a list's rows stand while, and after, the server is asked for them again, such as once a
 * change has made the list out of date (docs/modules/clients.md, vehicles.md and services.md, Web).
 */
export interface RowsRead {
  /** The rows are the ones the search before found, shown until the server answers this one. */
  readonly placeholder: boolean;
  /** The server is asked for the rows again, so they may change: the list is busy. */
  readonly busy: boolean;
  /** The last read of the rows failed, so they may be out of date: a notice says so. */
  readonly failed: boolean;
  /**
   * The rows are dimmed: only while they are read, since they may change. Rows that may be out of
   * date aren't, as the notice says so: dimmed for as long as that lasts, their smaller text would
   * be too faint to read.
   */
  readonly dimmed: boolean;
  /**
   * How many reads of the list's rows had failed when the last one that failed ended: a notice
   * tells each failure anew.
   */
  readonly failures: number;
  /** The next page is read. */
  readonly loadingMore: boolean;
  /**
   * Whether the next page may be asked for: not while anything is read, and not after rows that
   * may be out of date. A next page would go on from where they end, and its answer would clear
   * the failure, though they were never read again.
   */
  readonly canShowMore: boolean;
}

/** What the last read of a list's rows that ended left, as useRowsRead keeps it. */
export type RowsBefore = Pick<RowsRead, 'failed' | 'failures'>;

/**
 * How QUERY's rows stand, with BEFORE, what the last read of them that ended left. While a read is
 * in flight, the query still reports the error of whatever read failed before it, even of a next
 * page, whose rows the list holds as they were; so until it ends, the last read that ended stands,
 * with its count of failures, which the query of another search starts again from none.
 */
export function rowsRead(query: RowsQuery, before: RowsBefore): RowsRead {
  // The next page's own read changes none of the rows shown: its button says it loads.
  const busy = query.isPlaceholderData || (query.isFetching && !query.isFetchingNextPage);
  const ended = !query.isFetching;
  const failed = ended ? query.isRefetchError : before.failed;
  return {
    placeholder: query.isPlaceholderData,
    busy,
    failed,
    dimmed: busy,
    failures: ended && failed ? query.errorUpdateCount : before.failures,
    loadingMore: query.isFetchingNextPage,
    canShowMore: ended && !failed,
  };
}

/** How the rows of the list QUERY stand, remembering what the last read of them that ended left. */
export function useRowsRead(query: RowsQuery): RowsRead {
  const [before, setBefore] = useState<RowsBefore>({ failed: false, failures: 0 });
  const read = rowsRead(query, before);
  // Once a read ends, what it found stands while the next one is in flight.
  if (read.failed !== before.failed || read.failures !== before.failures) {
    setBefore({ failed: read.failed, failures: read.failures });
  }
  return read;
}
