// Types only from contracts: its zod schemas, which the page never needs, would load zod.
import type { Backup, BackupRestore } from '@motoservice/contracts';
import { canonicalCode, DEVICE_NAME_MAX_LENGTH, SETUP_CODE_GROUPS } from '@motoservice/domain';
import { fill, formatDateTime, formatFileSize, plural, ru } from '@motoservice/i18n';
import { Alert, Button, Field, Input, Select } from '@motoservice/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ACCESS_KEY } from '../api/auth.ts';
import { isRefusal, ServerResponseError, ServerUnreachableError } from '../api/client.ts';
import {
  restoreAtSetup,
  setupBackupsList,
  setupBackupsQuery,
  setupQuery,
  setupStateNow,
} from '../api/setup.ts';
import { AuthPage } from '../auth/auth-page.tsx';
import { minutesToWait } from '../auth/sign-in-form.tsx';
import { Restarting } from '../backups/restarting.tsx';
import { browserTimeZone } from './time-zones.ts';
import { typedCode } from './typed-code.ts';

/** How often a page in safe mode asks whether the server has left it, as another PC restored. */
const SAFE_MODE_POLL_MS = 5_000;

/** A restore the server has taken: what to tell the user, and the latest restore before it. */
interface Restart {
  readonly message: string;
  readonly since: number | null;
}

/**
 * Restoring a backup with the setup code (architecture §15): on a server in SAFE_MODE, which found
 * its database damaged, or in place of the setup, on a server that replaces another, with ON_BACK
 * back to the setup. The server pairs this PC in the restored data, restarts, and the page opens
 * again once it is back, to sign in with an account of the backup's.
 */
export function RestoreAtSetup({
  safeMode,
  onBack,
}: {
  readonly safeMode: boolean;
  readonly onBack?: () => void;
}) {
  const text = ru.app.setup.restore;
  const list = useQuery(setupBackupsQuery);
  const [restart, setRestart] = useState<Restart | null>(null);
  // The server has no workshop time zone to give yet: the PC's own.
  const [timeZone] = useState(browserTimeZone);
  // Other PCs wait on this page too: once one of them restores, the page opens again.
  const setup = useQuery({
    ...setupQuery,
    enabled: safeMode && restart === null,
    refetchInterval: SAFE_MODE_POLL_MS,
  });
  const leftSafeMode = safeMode && restart === null && setup.data?.safeMode === false;
  const lastRestore = list.data?.lastRestore ?? null;
  useEffect(() => {
    if (leftSafeMode) window.location.reload();
  }, [leftSafeMode]);

  return (
    <AuthPage
      title={safeMode ? text.safeModeHeading : text.heading}
      unreachable={list.error instanceof ServerUnreachableError}
    >
      {restart !== null ? (
        <Restarting message={restart.message} since={restart.since} isBack={serverIsBack} />
      ) : (
        <>
          {safeMode ? (
            <div className="space-y-2 text-sm">
              <p>{text.safeModeIntro}</p>
              <p className="text-muted-foreground">{text.safeModeKept}</p>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{text.intro}</p>
          )}
          {lastRestore !== null && lastRestore.outcome !== 'restored' && (
            <LastRestoreFailed restore={lastRestore} timeZone={timeZone} />
          )}
          {list.data === undefined ? (
            list.isError ? (
              <div className="space-y-3">
                <Alert variant="destructive">{text.loadFailed}</Alert>
                <Button variant="outline" onClick={() => void list.refetch()}>
                  {ru.app.backups.retry}
                </Button>
              </div>
            ) : (
              <p role="status" className="text-sm text-muted-foreground">
                {ru.app.loading}
              </p>
            )
          ) : list.data.backups.length === 0 ? (
            <div className="space-y-3">
              <p className="text-sm">{text.none}</p>
              <Button
                variant="outline"
                disabled={list.isFetching}
                onClick={() => void list.refetch()}
              >
                {text.refresh}
              </Button>
            </div>
          ) : (
            <RestoreForm
              backups={list.data.backups}
              safeMode={safeMode}
              timeZone={timeZone}
              onRestarting={(message) =>
                // The latest restore as the list gave it when the server took this one.
                setRestart({ message, since: lastRestore?.at ?? null })
              }
            />
          )}
          {onBack !== undefined && (
            <div className="border-t pt-4">
              <Button variant="outline" onClick={onBack}>
                {text.back}
              </Button>
            </div>
          )}
        </>
      )}
    </AuthPage>
  );
}

interface Mistakes {
  readonly code?: string;
  readonly deviceName?: string;
}

function RestoreForm({
  backups,
  safeMode,
  timeZone,
  onRestarting,
}: {
  readonly backups: readonly Backup[];
  readonly safeMode: boolean;
  readonly timeZone: string;
  readonly onRestarting: (message: string) => void;
}) {
  const text = ru.app.setup.restore;
  const queryClient = useQueryClient();
  const [backupName, setBackupName] = useState(backups[0]?.name ?? '');
  const [code, setCode] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [mistakes, setMistakes] = useState<Mistakes>({});
  // Counts the checks that found mistakes, each of which moves the focus to the first of them.
  const [checks, setChecks] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  // One gone since the list was read leaves the newest chosen.
  const chosen = backups.find((backup) => backup.name === backupName) ?? backups[0];
  const restoring = useMutation({
    mutationFn: restoreAtSetup,
    onSuccess: (_answer, { backup }) => {
      const made = backups.find(({ name }) => name === backup)?.createdAt;
      const dateTime = made === undefined ? '' : formatDateTime(made, timeZone);
      onRestarting(fill(ru.app.backups.restore.restarting, { dateTime }));
    },
    onError: (error) => {
      // One asked for already, from this page or another PC: the server restarts all the same.
      if (isRefusal(error, 'CONFLICT')) onRestarting(ru.app.backups.restore.pending);
      // Gone since the list showed it: the list says what is there now.
      if (isRefusal(error, 'NOT_FOUND')) void queryClient.invalidateQueries(setupBackupsQuery);
      if (isRefusal(error, 'INVALID_SETUP_CODE')) {
        setMistakes({ code: ru.app.setup.code.wrong });
        setChecks((count) => count + 1);
      }
      // Set up meanwhile, or no longer in the mode this page was for: the gate asks again.
      if (isRefusal(error, 'ALREADY_SET_UP') || isRefusal(error, 'SAFE_MODE')) {
        void queryClient.invalidateQueries(setupQuery);
        void queryClient.invalidateQueries({ queryKey: ACCESS_KEY });
      }
    },
  });
  const failure = restoring.error === null ? null : restoreFailure(restoring.error);

  useEffect(() => {
    if (checks > 0) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [checks]);

  return (
    <form
      ref={form}
      noValidate
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const found: Mistakes = {
          ...(canonicalCode(code, SETUP_CODE_GROUPS) === undefined && {
            code: ru.app.setup.code.incomplete,
          }),
          ...(deviceName.trim() === '' && { deviceName: ru.app.form.required }),
        };
        setMistakes(found);
        if (Object.keys(found).length > 0) {
          setChecks((count) => count + 1);
          return;
        }
        if (chosen === undefined || restoring.isPending) return;
        restoring.mutate({ code, backup: chosen.name, device: { name: deviceName } });
      }}
    >
      <fieldset disabled={restoring.isPending} className="space-y-4">
        <Field label={text.backup}>
          {(control) => (
            <Select
              {...control}
              name="backup"
              value={chosen?.name}
              onChange={(event) => setBackupName(event.target.value)}
            >
              {backups.map((backup) => (
                <option key={backup.name} value={backup.name}>
                  {fill(text.backupOption, {
                    dateTime: formatDateTime(backup.createdAt, timeZone),
                    size: formatFileSize(backup.size),
                  })}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label={ru.app.setup.code.label}
          hint={safeMode ? text.safeModeCodeHint : ru.app.setup.code.hint}
          error={mistakes.code}
        >
          {(control) => (
            <Input
              {...control}
              name="code"
              value={code}
              onChange={(event) => {
                setCode(typedCode(event.target.value, SETUP_CODE_GROUPS));
                setMistakes((before) => ({ ...before, code: undefined }));
              }}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              className="font-mono text-lg tracking-widest"
            />
          )}
        </Field>
        <Field
          label={ru.app.setup.workshop.device}
          hint={ru.app.setup.workshop.deviceHint}
          error={mistakes.deviceName}
        >
          {(control) => (
            <Input
              {...control}
              name="deviceName"
              value={deviceName}
              onChange={(event) => {
                setDeviceName(event.target.value);
                setMistakes((before) => ({ ...before, deviceName: undefined }));
              }}
              autoComplete="off"
              maxLength={DEVICE_NAME_MAX_LENGTH}
            />
          )}
        </Field>
        {restoring.isPending && (
          <p role="status" className="text-sm text-muted-foreground">
            {ru.app.backups.restore.checking}
          </p>
        )}
        {failure !== null && <Alert variant="destructive">{failure}</Alert>}
        <div className="flex justify-end">
          <Button type="submit">{restoring.isPending ? text.submitting : text.submit}</Button>
        </div>
      </fieldset>
    </form>
  );
}

/** The latest restore, which failed: only a failure matters on this page. */
export function LastRestoreFailed({
  restore,
  timeZone,
}: {
  readonly restore: BackupRestore;
  readonly timeZone: string;
}) {
  const text = ru.app.setup.restore;
  const dateTime = formatDateTime(restore.at, timeZone);
  return (
    <Alert variant="destructive">
      {restore.backupCreatedAt === null
        ? fill(text.lastFailedUnnamed, { dateTime })
        : fill(text.lastFailed, {
            backup: formatDateTime(restore.backupCreatedAt, timeZone),
            dateTime,
          })}
    </Alert>
  );
}

/**
 * Whether the server is back from the restore: set up, as the restored data is, or with a latest
 * restore newer than SINCE, as one that failed leaves. Until then it answers as before, or not at
 * all.
 */
async function serverIsBack(since: number | null): Promise<boolean> {
  try {
    if (!(await setupStateNow()).needed) return true;
    const { lastRestore } = await setupBackupsList();
    return lastRestore !== null && lastRestore.at !== since;
  } catch {
    return false;
  }
}

/**
 * Why the server took no restore, or that it didn't answer, so it may have taken one. Nothing for
 * a wrong code, which shows at its field, nor for what makes the gate ask again.
 */
function restoreFailure(error: Error): string | null {
  const text = ru.app.backups.restore;
  if (error instanceof ServerUnreachableError) return text.unreachable;
  if (isRefusal(error, 'INVALID_SETUP_CODE')) return null;
  if (isRefusal(error, 'ALREADY_SET_UP') || isRefusal(error, 'SAFE_MODE')) return null;
  if (isRefusal(error, 'RATE_LIMITED')) {
    return plural(minutesToWait(error.retryAfterSeconds), ru.app.setup.rateLimited);
  }
  if (isRefusal(error, 'SETUP_IN_PROGRESS')) return ru.app.setup.restore.inProgress;
  if (isRefusal(error, 'BACKUP_DAMAGED')) return text.damaged;
  if (isRefusal(error, 'BACKUP_BEFORE_SETUP')) return text.beforeSetup;
  if (isRefusal(error, 'BACKUP_NO_SPACE')) return text.noSpace;
  if (isRefusal(error, 'NOT_FOUND')) return text.notFound;
  if (error instanceof ServerResponseError && error.status === 503) return text.unavailable;
  if (error instanceof ServerResponseError && error.status < 500) return text.refused;
  return text.failed;
}
