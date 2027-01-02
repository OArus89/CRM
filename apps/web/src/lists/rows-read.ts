import { useState } from 'react';

/** What a list's infinite query says of its rows, as far as the list needs it. */
export interface RowsQuery {
  readonly isPlaceholderData: boolean;
  readonly isFetching: boolean;
  readonly isFetchingNextPage: boolean;
  readonly isRefetchError: boolean;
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
  /** The rows are dimmed: they may change, or be out of date. */
  readonly dimmed: boolean;
  /**
   * Whether the next page may be asked for: not while anything is read, and not after rows that
   * may be out of date. A next page would go on from where they end, and its answer would clear
   * the failure, though they were never read again.
   */
  readonly canShowMore: boolean;
}

/**
 * How QUERY's rows stand, with FAILED_BEFORE, whether the last read of them that ended failed.
 * While a read is in flight, the query still reports the error of whatever read failed before it,
 * even of a next page, whose rows the list holds as they were; so until it ends, the last read
 * that ended stands.
 */
export function rowsRead(query: RowsQuery, failedBefore: boolean): RowsRead {
  // The next page's own read changes none of the rows shown: its button says it loads.
  const busy = query.isPlaceholderData || (query.isFetching && !query.isFetchingNextPage);
  const failed = query.isFetching ? failedBefore : query.isRefetchError;
  return {
    placeholder: query.isPlaceholderData,
    busy,
    failed,
    dimmed: busy || failed,
    canShowMore: !query.isFetching && !failed,
  };
}

/** How the rows of the list QUERY stand, remembering whether the last read of them failed. */
export function useRowsRead(query: RowsQuery): RowsRead {
  const [failedBefore, setFailedBefore] = useState(false);
  const read = rowsRead(query, failedBefore);
  // Once a read ends, what it found stands while the next one is in flight.
  if (read.failed !== failedBefore) setFailedBefore(read.failed);
  return read;
}
