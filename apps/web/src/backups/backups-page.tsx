import type { Backup, BackupList, BackupRestore } from '@motoservice/contracts';
import { fill, formatDateTime, formatFileSize, plural, ru } from '@motoservice/i18n';
import { Alert, Button, buttonClasses } from '@motoservice/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DatabaseBackup, Download, History } from 'lucide-react';
import { useState } from 'react';
import { backupDownloadUrl, BACKUPS_KEY, backupsQuery, createBackup } from '../api/backups.ts';
import { isRefusal, ServerUnreachableError } from '../api/client.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { workshopTimeZone } from '../setup/time-zones.ts';
import { RestoreDialog } from './restore-dialog.tsx';

/**
 * Settings → Backups (architecture §15): the backups the server keeps, how the latest fared, one
 * made now, downloads, and restoring one. The server allows it only with backups.manage, and a
 * restore with backups.restore besides.
 */
export function BackupsPage() {
  const { session } = useSignedIn();
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{ru.app.backups.heading}</h1>
      {session.permissions.includes('backups.manage') ? (
        <Backups
          timeZone={workshopTimeZone(session)}
          canRestore={session.permissions.includes('backups.restore')}
        />
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.backups.noPermission}</p>
      )}
    </div>
  );
}

function Backups({
  timeZone,
  canRestore,
}: {
  readonly timeZone: string;
  readonly canRestore: boolean;
}) {
  const queryClient = useQueryClient();
  const [restoring, setRestoring] = useState<Backup | null>(null);
  const backups = useQuery(backupsQuery);
  const create = useMutation({
    mutationFn: createBackup,
    // Whatever came of it, the list changed: a new backup, or a failure to show.
    onSettled: () => queryClient.invalidateQueries({ queryKey: BACKUPS_KEY }),
  });

  if (backups.data === undefined) {
    if (backups.isError) {
      return (
        <Alert variant="destructive" className="max-w-2xl space-y-3">
          <p>{ru.app.backups.loadFailed}</p>
          <Button variant="outline" onClick={() => void backups.refetch()}>
            {ru.app.backups.retry}
          </Button>
        </Alert>
      );
    }
    return <p className="text-sm text-muted-foreground">{ru.app.loading}</p>;
  }

  const list = backups.data;
  return (
    <>
      <p className="max-w-2xl text-sm text-muted-foreground">{scheduleText(list)}</p>
      {list.lastRestore !== null && <LastRestore restore={list.lastRestore} timeZone={timeZone} />}
      {list.lastFailure !== null && (
        <Alert variant="destructive" className="max-w-2xl space-y-1">
          <p>
            {fill(ru.app.backups.lastFailure, {
              dateTime: formatDateTime(list.lastFailure.at, timeZone),
              reason: reasonText(list.lastFailure.reason),
            })}
          </p>
          {list.retryAt !== null && (
            <p>
              {fill(ru.app.backups.retryAt, { dateTime: formatDateTime(list.retryAt, timeZone) })}
            </p>
          )}
        </Alert>
      )}
      <div className="space-y-2">
        <Button disabled={create.isPending} onClick={() => create.mutate()}>
          <DatabaseBackup aria-hidden="true" />
          {create.isPending ? ru.app.backups.creating : ru.app.backups.create}
        </Button>
        {create.isSuccess && (
          <p role="status" className="text-sm">
            {fill(ru.app.backups.created, {
              dateTime: formatDateTime(create.data.createdAt, timeZone),
            })}
          </p>
        )}
        {create.isError && (
          <Alert variant="destructive" className="max-w-2xl">
            {createFailure(create.error)}
          </Alert>
        )}
      </div>
      <BackupRows
        backups={list.backups}
        timeZone={timeZone}
        {...(canRestore && { onRestore: setRestoring })}
      />
      <p className="max-w-2xl text-sm text-muted-foreground">{ru.app.backups.downloadWarning}</p>
      <RestoreDialog
        backup={restoring}
        lastRestoreAt={list.lastRestore?.at ?? null}
        timeZone={timeZone}
        onClose={() => setRestoring(null)}
      />
    </>
  );
}

function BackupRows({
  backups,
  timeZone,
  onRestore,
}: {
  readonly backups: readonly Backup[];
  readonly timeZone: string;
  /** Offers to restore each backup, for a user who may. */
  readonly onRestore?: (backup: Backup) => void;
}) {
  if (backups.length === 0) {
    return <p className="text-sm text-muted-foreground">{ru.app.backups.empty}</p>;
  }
  return (
    <ul
      aria-label={ru.app.backups.listLabel}
      className="max-w-2xl divide-y rounded-lg border bg-card"
    >
      {backups.map((backup) => {
        const dateTime = formatDateTime(backup.createdAt, timeZone);
        return (
          <li key={backup.name} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
            <div className="min-w-0 flex-1 basis-48">
              <p className="font-medium">{dateTime}</p>
              <p className="text-sm text-muted-foreground">{formatFileSize(backup.size)}</p>
            </div>
            <a
              className={buttonClasses('outline')}
              href={backupDownloadUrl(backup.name)}
              download={backup.name}
              aria-label={fill(ru.app.backups.downloadNamed, { dateTime })}
            >
              <Download aria-hidden="true" />
              {ru.app.backups.download}
            </a>
            {onRestore !== undefined && (
              <Button
                variant="outline"
                aria-label={fill(ru.app.backups.restore.actionNamed, { dateTime })}
                onClick={() => onRestore(backup)}
              >
                <History aria-hidden="true" />
                {ru.app.backups.restore.action}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** What came of the latest restore: a failure stands out, a restore that worked doesn't. */
function LastRestore({
  restore,
  timeZone,
}: {
  readonly restore: BackupRestore;
  readonly timeZone: string;
}) {
  const text = ru.app.backups.lastRestore;
  const dateTime = formatDateTime(restore.at, timeZone);
  const backup =
    restore.backupCreatedAt === null ? null : formatDateTime(restore.backupCreatedAt, timeZone);
  // An outcome this client doesn't know reads as a failure.
  if (restore.outcome === 'restored') {
    return (
      <p className="max-w-2xl text-sm">
        {backup === null
          ? fill(text.restoredUnnamed, { dateTime })
          : fill(text.restored, { backup, dateTime })}
      </p>
    );
  }
  // Whatever the reason, the details are in the server's log.
  return (
    <Alert variant="destructive" className="max-w-2xl">
      {backup === null
        ? fill(text.failedUnnamed, { dateTime })
        : fill(text.failed, { backup, dateTime })}
    </Alert>
  );
}

/** When the day's backup is due, and how many the server keeps. */
function scheduleText(list: BackupList): string {
  return fill(ru.app.backups.schedule, {
    time: `${String(list.dailyHour).padStart(2, '0')}:00`,
    days: plural(list.keptDaily, ru.app.backups.days),
    weeks: plural(list.keptWeekly, ru.app.backups.weeks),
  });
}

/** Why the latest backup failed; a reason this client doesn't know reads as an error. */
function reasonText(reason: string): string {
  switch (reason) {
    case 'no-space':
      return ru.app.backups.reasons.noSpace;
    case 'check-failed':
      return ru.app.backups.reasons.checkFailed;
    default:
      return ru.app.backups.reasons.failed;
  }
}

/** Why a backup made now failed, or that the server didn't answer, so it may have been made. */
function createFailure(error: unknown): string {
  if (error instanceof ServerUnreachableError) return ru.app.backups.createFailed.unreachable;
  if (isRefusal(error, 'BACKUP_NO_SPACE')) return ru.app.backups.createFailed.noSpace;
  if (isRefusal(error, 'BACKUP_CHECK_FAILED')) return ru.app.backups.createFailed.checkFailed;
  return ru.app.backups.createFailed.failed;
}
