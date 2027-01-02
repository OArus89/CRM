import { Alert, Button, cn } from '@motoservice/ui';
import type { ReactNode } from 'react';
import type { RowsRead } from './rows-read.ts';

/**
 * A list's rows, named LABEL, as READ says they stand: busy while the server is asked for them
 * again, and dimmed until it answers, or for as long as its last answer failed.
 */
export function RowList({
  label,
  read,
  children,
}: {
  readonly label: string;
  readonly read: RowsRead;
  readonly children: ReactNode;
}) {
  return (
    <ul
      aria-label={label}
      aria-busy={read.busy}
      className={cn(
        'divide-y rounded-lg border bg-card transition-opacity',
        read.dimmed && 'opacity-60',
      )}
    >
      {children}
    </ul>
  );
}

/**
 * Above a list's rows, once reading them again has failed: MESSAGE says that they may be out of
 * date, and the button RETRY reads them again.
 */
export function RefreshFailed({
  message,
  retry,
  onRetry,
}: {
  readonly message: string;
  readonly retry: string;
  readonly onRetry: () => void;
}) {
  return (
    <Alert variant="destructive" className="space-y-3">
      <p>{message}</p>
      <Button variant="outline" onClick={onRetry}>
        {retry}
      </Button>
    </Alert>
  );
}
