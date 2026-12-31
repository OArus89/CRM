import { ru } from '@motoservice/i18n';
import { Alert, Button } from '@motoservice/ui';
import { useEffect, useRef, useState } from 'react';

/** How often the page asks whether the server is back, and after how long it calls that slow. */
const POLL_MS = 2_000;
const SLOW_MS = 5 * 60_000;

/**
 * While the server restores a backup and restarts (architecture §15): it says MESSAGE, asks every
 * few seconds whether the server is back, by IS_BACK with SINCE, the latest restore before this
 * one, and opens the page again once it is, so that nothing from the replaced data stays. IS_BACK
 * is a function of the module, so that it stays the same from one render to the next.
 */
export function Restarting({
  message,
  since,
  isBack,
}: {
  readonly message: string;
  readonly since: number | null;
  readonly isBack: (since: number | null) => Promise<boolean>;
}) {
  const text = ru.app.backups.restore;
  const [slow, setSlow] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  // The button that had the focus is gone: the heading takes it, and a screen reader goes on there.
  useEffect(() => heading.current?.focus(), []);

  useEffect(() => {
    let stopped = false;
    const started = Date.now();
    void (async () => {
      while (!stopped) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (stopped) return;
        if (await isBack(since)) {
          window.location.reload();
          return;
        }
        if (Date.now() - started >= SLOW_MS) setSlow(true);
      }
    })();
    return () => {
      stopped = true;
    };
  }, [since, isBack]);

  return (
    <div className="space-y-4">
      <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">
        {text.restartingHeading}
      </h2>
      <p role="status" className="text-sm text-muted-foreground">
        {message}
      </p>
      {slow && (
        // A way out: a server that never comes back, or one that keeps a finished restore's
        // record and answers CONFLICT, which leaves nothing to wait for.
        <>
          <Alert variant="destructive">{text.slow}</Alert>
          <div className="flex justify-end">
            <Button onClick={() => window.location.reload()}>{text.reload}</Button>
          </div>
        </>
      )}
    </div>
  );
}
