import { ru } from '@motoservice/i18n';
import { Alert, Button, cn, type ButtonProps } from '@motoservice/ui';
import { useCallback, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useRowsRead, type RowsQuery, type RowsRead } from './rows-read.ts';

/** What a list screen's infinite query offers for its rows, as far as RowList needs it. */
export interface RowsSource extends RowsQuery {
  readonly hasNextPage: boolean;
  readonly isFetchNextPageError: boolean;
  readonly fetchNextPage: () => Promise<unknown>;
  readonly refetch: () => Promise<unknown>;
}

/** A list screen's words for its rows, as each screen's catalog section has them. */
export interface RowsText {
  /** The list's name, for screen readers. */
  readonly listLabel: string;
  /** That reading the rows again failed, so that they may be out of date. */
  readonly refreshFailed: string;
  readonly retry: string;
  readonly more: string;
  /** That the next page couldn't be read. */
  readonly loadFailed: string;
}

/**
 * A list screen's rows, CHILDREN, as its infinite query SOURCE reads them, or EMPTY's text when
 * there are none, in TEXT's words (docs/modules/clients.md, vehicles.md and services.md, Web):
 * - while the server is asked for them, they stay, marked busy, and dimmed;
 * - once reading them again has failed, a notice above them says that they may be out of date,
 *   with a button that reads them again, and so does the place of the button that shows more of
 *   them, which waits until they are read again;
 * - a retry that goes through takes the notice away, and the focus from its button to them.
 */
export function RowList({
  source,
  text,
  empty,
  children,
}: {
  readonly source: RowsSource;
  readonly text: RowsText;
  readonly empty: string;
  readonly children: readonly ReactNode[];
}) {
  const read = useRowsRead(source);
  // The rows shown, or the text that there are none: either takes the focus after a retry.
  const shown = useRef<HTMLElement | null>(null);
  const show = useCallback((element: HTMLElement | null) => {
    shown.current = element;
  }, []);
  const retried = useRef(false);
  const retry = () => {
    retried.current = true;
    void source.refetch();
  };
  useLayoutEffect(() => {
    if (!retried.current || read.busy) return;
    retried.current = false;
    // A retry that goes through takes the notice away, and the button in it: a focus that was on
    // the button is left on the page, and goes to the rows. One that fails leaves the button.
    const focused = document.activeElement;
    if (!read.failed && (focused === null || focused === document.body))
      shown.current?.focus({ preventScroll: true });
  }, [read.busy, read.failed]);

  return (
    <>
      {read.failed && <RefreshFailed read={read} text={text} onRetry={retry} />}
      <div aria-busy={read.busy} className={cn('transition-opacity', read.dimmed && 'opacity-60')}>
        {children.length === 0 ? (
          <p ref={show} tabIndex={-1} className="text-sm text-muted-foreground">
            {read.placeholder ? ru.app.loading : empty}
          </p>
        ) : (
          <ul
            ref={show}
            tabIndex={-1}
            aria-label={text.listLabel}
            className="divide-y rounded-lg border bg-card focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {children}
          </ul>
        )}
      </div>
      {source.isFetchNextPageError && <Alert variant="destructive">{text.loadFailed}</Alert>}
      {source.hasNextPage && (
        <MoreRows
          read={read}
          text={text}
          onMore={() => void source.fetchNextPage()}
          onRetry={retry}
        />
      )}
    </>
  );
}

/**
 * Above the rows, once reading them again has failed: that they may be out of date, told anew
 * for each failure, and the button that reads them again, which says that it loads meanwhile.
 */
function RefreshFailed({
  read,
  text,
  onRetry,
}: {
  readonly read: RowsRead;
  readonly text: RowsText;
  readonly onRetry: () => void;
}) {
  const message = useId();
  return (
    // Only the message is the alert, made anew for each failure, so that a screen reader says it
    // again: the box, and the button in it with a focus on it, stay.
    <Alert role="group" aria-labelledby={message} variant="destructive" className="space-y-3">
      <p key={read.failedAt} id={message} role="alert">
        {text.refreshFailed}
      </p>
      <HeldButton unavailable={read.busy} onPress={onRetry}>
        {read.busy ? ru.app.loading : text.retry}
      </HeldButton>
    </Alert>
  );
}

/**
 * Below the rows, while there are more: the button that shows them, which waits while the rows
 * are read. Once reading them again has failed, it says so too, for whoever has scrolled down to
 * it, and its button reads them again: the same button, so that a focus on it stays.
 */
function MoreRows({
  read,
  text,
  onMore,
  onRetry,
}: {
  readonly read: RowsRead;
  readonly text: RowsText;
  readonly onMore: () => void;
  readonly onRetry: () => void;
}) {
  const message = useId();
  const loading = read.failed ? read.busy : read.loadingMore;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      {read.failed && (
        <p id={message} className="text-sm text-destructive">
          {text.refreshFailed}
        </p>
      )}
      <HeldButton
        unavailable={read.failed ? read.busy : !read.canShowMore}
        aria-describedby={read.failed ? message : undefined}
        onPress={read.failed ? onRetry : onMore}
      >
        {loading ? ru.app.loading : read.failed ? text.retry : text.more}
      </HeldButton>
    </div>
  );
}

/**
 * An outline button that, while UNAVAILABLE, is marked so and ignores a press, rather than being
 * disabled: the browser moves the focus off a button as it is disabled, to the page, and a
 * keyboard on it loses its place.
 */
function HeldButton({
  unavailable,
  onPress,
  ...props
}: Omit<ButtonProps, 'disabled' | 'onClick'> & {
  readonly unavailable: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Button
      {...props}
      variant="outline"
      aria-disabled={unavailable}
      onClick={() => {
        if (!unavailable) onPress();
      }}
    />
  );
}
