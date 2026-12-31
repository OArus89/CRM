import type { Backup } from '@motoservice/contracts';
import { fill, formatDateTime, plural, ru } from '@motoservice/i18n';
import { Alert, Button, Dialog, Field, Input } from '@motoservice/ui';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { backupsList, restoreBackup } from '../api/backups.ts';
import { endsSession, isRefusal, ServerUnreachableError } from '../api/client.ts';
import { minutesToWait } from '../auth/sign-in-form.tsx';

/** How often the page asks whether the server is back, and after how long it calls that slow. */
const POLL_MS = 2_000;
const SLOW_MS = 5 * 60_000;

/**
 * Asks before restoring BACKUP, with the user's own password (architecture §15). Once the server
 * has taken the request, it says the server is restoring the backup, and opens the page again
 * once the server is back: restored, it has signed everyone out, and the page asks to sign in.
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
  const dateTime = backup === null ? '' : formatDateTime(backup.createdAt, timeZone);
  return (
    <Dialog open={backup !== null} label={fill(ru.app.backups.restore.heading, { dateTime })}>
      {backup !== null && (
        <Confirmation
          key={backup.name}
          backup={backup}
          dateTime={dateTime}
          lastRestoreAt={lastRestoreAt}
          onClose={onClose}
        />
      )}
    </Dialog>
  );
}

function Confirmation({
  backup,
  dateTime,
  lastRestoreAt,
  onClose,
}: {
  readonly backup: Backup;
  readonly dateTime: string;
  readonly lastRestoreAt: number | null;
  readonly onClose: () => void;
}) {
  const text = ru.app.backups.restore;
  const [password, setPassword] = useState('');
  const [missing, setMissing] = useState(false);
  const passwordField = useRef<HTMLInputElement>(null);
  const restoring = useMutation({
    mutationFn: restoreBackup,
    onError: (error) => {
      if (isRefusal(error, 'WRONG_PASSWORD')) {
        setPassword('');
        passwordField.current?.focus();
      }
    },
  });

  if (restoring.isSuccess) return <Restarting dateTime={dateTime} lastRestoreAt={lastRestoreAt} />;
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
      {restoring.error !== null && (
        <Alert variant="destructive">{restoreFailure(restoring.error)}</Alert>
      )}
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
 * While the server restores the backup and restarts: it asks every few seconds whether the server
 * is back, and opens the page again once it is, so that nothing from the replaced data stays.
 */
function Restarting({
  dateTime,
  lastRestoreAt,
}: {
  readonly dateTime: string;
  readonly lastRestoreAt: number | null;
}) {
  const text = ru.app.backups.restore;
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    let stopped = false;
    const started = Date.now();
    void (async () => {
      while (!stopped) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (stopped) return;
        if (await serverIsBack(lastRestoreAt)) {
          window.location.reload();
          return;
        }
        if (Date.now() - started >= SLOW_MS) setSlow(true);
      }
    })();
    return () => {
      stopped = true;
    };
  }, [lastRestoreAt]);

  return (
    <div className="space-y-4 p-6">
      <h2 className="text-lg font-semibold">{text.restartingHeading}</h2>
      <p role="status" className="text-sm text-muted-foreground">
        {fill(text.restarting, { dateTime })}
      </p>
      {slow && <Alert variant="destructive">{text.slow}</Alert>}
    </div>
  );
}

/**
 * Whether the server is back from the restore. Restored, it has signed everyone out; a restore
 * that failed leaves a newer lastRestore. Until then the server answers as before, or not at all.
 */
async function serverIsBack(lastRestoreAt: number | null): Promise<boolean> {
  try {
    const { lastRestore } = await backupsList();
    return lastRestore !== null && lastRestore.at !== lastRestoreAt;
  } catch (error) {
    return endsSession(error);
  }
}

/** Why the server took no restore, or that it didn't answer, so it may have taken one. */
function restoreFailure(error: Error): string {
  const text = ru.app.backups.restore;
  if (error instanceof ServerUnreachableError) return text.unreachable;
  if (isRefusal(error, 'WRONG_PASSWORD')) return text.wrongPassword;
  if (isRefusal(error, 'RATE_LIMITED')) {
    return plural(minutesToWait(error.retryAfterSeconds), text.rateLimited);
  }
  if (isRefusal(error, 'BACKUP_DAMAGED')) return text.damaged;
  if (isRefusal(error, 'BACKUP_BEFORE_SETUP')) return text.beforeSetup;
  if (isRefusal(error, 'BACKUP_NO_SPACE')) return text.noSpace;
  if (isRefusal(error, 'NOT_FOUND')) return text.notFound;
  if (isRefusal(error, 'CONFLICT')) return text.pending;
  return text.failed;
}
