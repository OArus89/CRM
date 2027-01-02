import { describe, expect, it } from 'vitest';
import { rowsRead, type RowsQuery, type RowsRead } from './rows-read.ts';

/** The query of a list whose rows are shown, with nothing in flight and nothing wrong. */
const SETTLED: RowsQuery = {
  isPlaceholderData: false,
  isFetching: false,
  isFetchingNextPage: false,
  isRefetchError: false,
};

/** A read of all the rows again, as after a change, or on coming back to the window. */
const REREADING: RowsQuery = { ...SETTLED, isFetching: true };

/** A read of all the rows again that failed: the query keeps the rows it had. */
const REREAD_FAILED: RowsQuery = { ...SETTLED, isRefetchError: true };

/**
 * The rows' read after each of QUERIES in turn, from a list that has just opened, as useRowsRead
 * carries whether the last read failed from one render to the next.
 */
function walk(...queries: RowsQuery[]): RowsRead[] {
  let failedBefore = false;
  return queries.map((query) => {
    const read = rowsRead(query, failedBefore);
    failedBefore = read.failed;
    return read;
  });
}

describe('rowsRead', () => {
  it('shows rows with nothing in flight as they are, with the next page to ask for', () => {
    expect(rowsRead(SETTLED, false)).toEqual({
      placeholder: false,
      busy: false,
      failed: false,
      dimmed: false,
      canShowMore: true,
    });
  });

  it('dims the rows of the search before, busy, until the server answers this one', () => {
    expect(rowsRead({ ...REREADING, isPlaceholderData: true }, false)).toEqual({
      placeholder: true,
      busy: true,
      failed: false,
      dimmed: true,
      canShowMore: false,
    });
  });

  it('dims the rows, busy, while they are read again', () => {
    expect(rowsRead(REREADING, false)).toEqual({
      placeholder: false,
      busy: true,
      failed: false,
      dimmed: true,
      canShowMore: false,
    });
  });

  it('keeps the rows as they are while the next page loads, with no second one to ask for', () => {
    expect(rowsRead({ ...REREADING, isFetchingNextPage: true }, false)).toEqual({
      placeholder: false,
      busy: false,
      failed: false,
      dimmed: false,
      canShowMore: false,
    });
  });

  it('keeps the rows, dimmed, once reading them again failed, and asks for no next page', () => {
    expect(rowsRead(REREAD_FAILED, false)).toEqual({
      placeholder: false,
      busy: false,
      failed: true,
      dimmed: true,
      canShowMore: false,
    });
  });

  it('says a read failed until one goes through, a retry in flight too', () => {
    const [failed, retrying, failedAgain, retryingAgain, through] = walk(
      REREAD_FAILED,
      // The query still reports the error while the retry is in flight.
      { ...REREADING, isRefetchError: true },
      REREAD_FAILED,
      { ...REREADING, isRefetchError: true },
      SETTLED,
    );
    expect(failed).toMatchObject({ failed: true, busy: false, dimmed: true });
    expect(retrying).toMatchObject({ failed: true, busy: true, dimmed: true });
    expect(failedAgain).toMatchObject({ failed: true, busy: false, dimmed: true });
    expect(retryingAgain).toMatchObject({ failed: true, busy: true, dimmed: true });
    expect(through).toMatchObject({ failed: false, busy: false, dimmed: false, canShowMore: true });
  });

  it('never takes a next page that failed for rows that may be out of date', () => {
    // The query reports a failed next page as no failed read of the rows; but once all of them
    // are read again, it reports that error as one of theirs while the read is in flight.
    const [nextPageFailed, reread, rereadFailed] = walk(
      SETTLED,
      { ...REREADING, isRefetchError: true },
      REREAD_FAILED,
    );
    expect(nextPageFailed).toMatchObject({ failed: false, dimmed: false, canShowMore: true });
    expect(reread).toMatchObject({ failed: false, busy: true, dimmed: true, canShowMore: false });
    expect(rereadFailed).toMatchObject({ failed: true, busy: false, dimmed: true });
  });

  it('keeps saying the rows may be out of date while another search loads over them', () => {
    const [failed, searching, found] = walk(
      REREAD_FAILED,
      { ...REREADING, isPlaceholderData: true },
      SETTLED,
    );
    expect(failed).toMatchObject({ failed: true });
    expect(searching).toMatchObject({ failed: true, placeholder: true, busy: true });
    expect(found).toMatchObject({ failed: false, placeholder: false, busy: false });
  });
});
