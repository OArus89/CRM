import type { Backup } from '@motoservice/contracts';
import { fill, formatDateTime, plural, ru } from '@motoservice/i18n';
import { Alert, Button, Dialog, Field, Input } from '@motoservice/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { BACKUPS_KEY, backupsList, restoreBackup } from '../api/backups.ts';
import {
  endsSession,
  isRefusal,
  ServerResponseError,
  ServerUnreachableError,
} from '../api/client.ts';
import { minutesToWait } from '../auth/sign-in-form.tsx';

/** How often the page asks whether the server is back, and after how long it calls that slow. */
const POLL_MS = 2_000;
const SLOW_MS = 5 * 60_000;

/** A restore the server has taken: what to tell the user, and the latest restore before it. */
interface Restart {
  readonly message: string;
  readonly since: number | null;
}

/**
 * Asks before restoring BACKUP, with the user's own password (architecture §15). Once the server
 * has taken the request, or had one already, it says the server is restoring a backup, and opens
 * the page again once the server is back: restored, it has signed everyone out, and the page asks
 * to sign in; failed, it says so.
 */
export function RestoreDialog({
  backup,
  lastRestoreAt,
  timeZone,
  onClose,
}: {
  readonly backup: Backup | null;
  /** When the latest restore the list gave ended, so that a newer one shows the server is back. */
  readonly lastRestoreAt: number | null;
  readonly timeZone: string;
  readonly onClose: () => void;
}) {
  const text = ru.app.backups.restore;
  const [restart, setRestart] = useState<Restart | null>(null);
  const dateTime = backup === null ? '' : formatDateTime(backup.createdAt, timeZone);
  return (
    <Dialog
      open={backup !== null}
      label={restart === null ? fill(text.heading, { dateTime }) : text.restartingHeading}
    >
      {backup !== null &&
        (restart === null ? (
          <Confirmation
            key={backup.name}
            backup={backup}
            dateTime={dateTime}
            // The latest restore as the list gave it when the server took this one: the list may
            // be read again meanwhile, and it may show the outcome before the dialog asks.
            onRestarting={(message) => setRestart({ message, since: lastRestoreAt })}
            onClose={onClose}
          />
        ) : (
          <Restarting message={restart.message} since={restart.since} />
        ))}
    </Dialog>
  );
}

function Confirmation({
  backup,
  dateTime,
  onRestarting,
  onClose,
}: {
  readonly backup: Backup;
  readonly dateTime: string;
  readonly onRestarting: (message: string) => void;
  readonly onClose: () => void;
}) {
  const text = ru.app.backups.restore;
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [missing, setMissing] = useState(false);
  const passwordField = useRef<HTMLInputElement>(null);
  const restoring = useMutation({
    mutationFn: restoreBackup,
    onSuccess: () => onRestarting(fill(text.restarting, { dateTime })),
    onError: (error) => {
      // One asked for already, from this page or another PC: the server restarts all the same.
      if (isRefusal(error, 'CONFLICT')) onRestarting(text.pending);
      // Gone since the list showed it: the list says what is there now.
      if (isRefusal(error, 'NOT_FOUND'))
        void queryClient.invalidateQueries({ queryKey: BACKUPS_KEY });
      if (isRefusal(error, 'WRONG_PASSWORD')) {
        setPassword('');
        passwordField.current?.focus();
      }
    },
  });
  const failure = restoring.error === null ? null : restoreFailure(restoring.error);

  return (
    <form
      noValidate
      className="space-y-4 p-6"
      onSubmit={(event) => {
        event.preventDefault();
        setMissing(password === '');
        if (password === '' || restoring.isPending) return;
        restoring.mutate({ name: backup.name, password });
      }}
    >
      <h2 className="text-lg font-semibold">{fill(text.heading, { dateTime })}</h2>
      <div className="space-y-2 text-sm text-muted-foreground">
        <p>{fill(text.dataLost, { dateTime })}</p>
        <p>{text.signInAgain}</p>
        <p>{text.kept}</p>
      </div>
      <Field label={text.password} error={missing ? ru.app.form.required : undefined}>
        {(control) => (
          <Input
            {...control}
            ref={passwordField}
            type="password"
            name="password"
            autoComplete="current-password"
            maxLength={1024}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        )}
      </Field>
      {restoring.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          {text.checking}
        </p>
      )}
      {failure !== null && <Alert variant="destructive">{failure}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={restoring.isPending} onClick={onClose}>
          {text.cancel}
        </Button>
        <Button type="submit" disabled={restoring.isPending}>
          {restoring.isPending ? text.confirming : text.confirm}
        </Button>
      </div>
    </form>
  );
}

/**
 * While the server restores a backup and restarts: it asks every few seconds whether the server
 * is back, and opens the page again once it is, so that nothing from the replaced data stays.
 */
function Restarting({ message, since }: Restart) {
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
        if (await serverIsBack(since)) {
          window.location.reload();
          return;
        }
        if (Date.now() - started >= SLOW_MS) setSlow(true);
      }
    })();
    return () => {
      stopped = true;
    };
  }, [since]);

  return (
    <div className="space-y-4 p-6">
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

/**
 * Whether the server is back from the restore. Restored, it has signed everyone out; a restore
 * that failed leaves a lastRestore newer than SINCE. Until then the server answers as before, or
 * not at all.
 */
async function serverIsBack(since: number | null): Promise<boolean> {
  try {
    const { lastRestore } = await backupsList();
    return lastRestore !== null && lastRestore.at !== since;
  } catch (error) {
    return endsSession(error);
  }
}

/**
 * Why the server took no restore, or that it didn't answer, so it may have taken one. Nothing
 * when the session has ended: the sign-in gate says that.
 */
function restoreFailure(error: Error): string | null {
  const text = ru.app.backups.restore;
  if (error instanceof ServerUnreachableError) return text.unreachable;
  if (endsSession(error)) return null;
  if (isRefusal(error, 'WRONG_PASSWORD')) return text.wrongPassword;
  if (isRefusal(error, 'RATE_LIMITED')) {
    return plural(minutesToWait(error.retryAfterSeconds), text.rateLimited);
  }
  if (isRefusal(error, 'FORBIDDEN')) return text.forbidden;
  if (isRefusal(error, 'BACKUP_DAMAGED')) return text.damaged;
  if (isRefusal(error, 'BACKUP_BEFORE_SETUP')) return text.beforeSetup;
  if (isRefusal(error, 'BACKUP_NO_SPACE')) return text.noSpace;
  if (isRefusal(error, 'NOT_FOUND')) return text.notFound;
  if (error instanceof ServerResponseError && error.status === 503) return text.unavailable;
  if (error instanceof ServerResponseError && error.status < 500) return text.refused;
  return text.failed;
}
