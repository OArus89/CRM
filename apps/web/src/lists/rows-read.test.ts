import { describe, expect, it } from 'vitest';
import { rowsRead, type RowsBefore, type RowsQuery, type RowsRead } from './rows-read.ts';

/** The query of a list whose rows are shown, with nothing in flight and nothing wrong. */
const SETTLED: RowsQuery = {
  isPlaceholderData: false,
  isFetching: false,
  isFetchingNextPage: false,
  isRefetchError: false,
  errorUpdatedAt: 0,
};

/** A read of all the rows again, as after a change, or on coming back to the window. */
const REREADING: RowsQuery = { ...SETTLED, isFetching: true };

/** A read of all the rows again that failed: the query keeps the rows it had. */
const REREAD_FAILED: RowsQuery = { ...SETTLED, isRefetchError: true, errorUpdatedAt: 1 };

/** What a list that has just opened has left from reads before: nothing. */
const OPENED: RowsBefore = { failed: false, failedAt: 0 };

/**
 * The rows' read after each of QUERIES in turn, from a list that has just opened, as useRowsRead
 * carries what the last read that ended left from one render to the next.
 */
function walk(...queries: RowsQuery[]): RowsRead[] {
  let before = OPENED;
  return queries.map((query) => {
    const read = rowsRead(query, before);
    before = { failed: read.failed, failedAt: read.failedAt };
    return read;
  });
}

describe('rowsRead', () => {
  it('shows rows with nothing in flight as they are, with the next page to ask for', () => {
    expect(rowsRead(SETTLED, OPENED)).toEqual({
      placeholder: false,
      busy: false,
      failed: false,
      dimmed: false,
      failedAt: 0,
      loadingMore: false,
      canShowMore: true,
    });
  });

  it('dims the rows of the search before, busy, until the server answers this one', () => {
    expect(rowsRead({ ...REREADING, isPlaceholderData: true }, OPENED)).toEqual({
      placeholder: true,
      busy: true,
      failed: false,
      dimmed: true,
      failedAt: 0,
      loadingMore: false,
      canShowMore: false,
    });
  });

  it('dims the rows, busy, while they are read again', () => {
    expect(rowsRead(REREADING, OPENED)).toEqual({
      placeholder: false,
      busy: true,
      failed: false,
      dimmed: true,
      failedAt: 0,
      loadingMore: false,
      canShowMore: false,
    });
  });

  it('keeps the rows as they are while the next page loads, with no second one to ask for', () => {
    expect(rowsRead({ ...REREADING, isFetchingNextPage: true }, OPENED)).toEqual({
      placeholder: false,
      busy: false,
      failed: false,
      dimmed: false,
      failedAt: 0,
      loadingMore: true,
      canShowMore: false,
    });
  });

  it('keeps the rows, not dimmed, once reading them again failed, and asks for no next page', () => {
    expect(rowsRead(REREAD_FAILED, OPENED)).toEqual({
      placeholder: false,
      busy: false,
      failed: true,
      dimmed: false,
      failedAt: 1,
      loadingMore: false,
      canShowMore: false,
    });
  });

  it('says a read failed until one goes through, a retry in flight too, and counts each', () => {
    const [failed, retrying, failedAgain, retryingAgain, through] = walk(
      REREAD_FAILED,
      // The query still reports the error while the retry is in flight.
      { ...REREADING, isRefetchError: true, errorUpdatedAt: 1 },
      { ...REREAD_FAILED, errorUpdatedAt: 2 },
      { ...REREADING, isRefetchError: true, errorUpdatedAt: 2 },
      { ...SETTLED, errorUpdatedAt: 2 },
    );
    expect(failed).toMatchObject({ failed: true, busy: false, dimmed: false, failedAt: 1 });
    expect(retrying).toMatchObject({ failed: true, busy: true, dimmed: true, failedAt: 1 });
    expect(failedAgain).toMatchObject({ failed: true, busy: false, dimmed: false, failedAt: 2 });
    expect(retryingAgain).toMatchObject({ failed: true, busy: true, dimmed: true });
    expect(through).toMatchObject({ failed: false, busy: false, dimmed: false, canShowMore: true });
  });

  it('never takes a next page that failed for rows that may be out of date', () => {
    // The query reports a failed next page as no failed read of the rows; but once all of them
    // are read again, it reports that error as one of theirs while the read is in flight.
    const [nextPageFailed, reread, rereadFailed] = walk(
      { ...SETTLED, errorUpdatedAt: 1 },
      { ...REREADING, isRefetchError: true, errorUpdatedAt: 1 },
      { ...REREAD_FAILED, errorUpdatedAt: 2 },
    );
    expect(nextPageFailed).toMatchObject({ failed: false, dimmed: false, canShowMore: true });
    expect(reread).toMatchObject({ failed: false, busy: true, dimmed: true, canShowMore: false });
    expect(rereadFailed).toMatchObject({ failed: true, busy: false, dimmed: false });
  });

  it('keeps saying the rows may be out of date while another search loads over them', () => {
    // The other search's query has failed no read: the failure before is told no second time.
    const [failed, searching, found] = walk(
      REREAD_FAILED,
      { ...REREADING, isPlaceholderData: true },
      SETTLED,
    );
    expect(failed).toMatchObject({ failed: true, failedAt: 1 });
    expect(searching).toMatchObject({ failed: true, failedAt: 1, placeholder: true, busy: true });
    expect(found).toMatchObject({ failed: false, placeholder: false, busy: false });
  });

  it('tells a failure of another search anew, though that search had failed as often', () => {
    // Each search's query counts its own failures: the first of each would be told as one.
    const [first, searching, second] = walk(
      { ...REREAD_FAILED, errorUpdatedAt: 1_000 },
      { ...REREADING, isRefetchError: true, errorUpdatedAt: 900 },
      { ...REREAD_FAILED, errorUpdatedAt: 2_000 },
    );
    expect(first).toMatchObject({ failed: true, failedAt: 1_000 });
    expect(searching).toMatchObject({ failed: true, failedAt: 1_000 });
    expect(second).toMatchObject({ failed: true, failedAt: 2_000 });
  });
});
