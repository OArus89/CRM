// Types only from contracts: its zod schemas, which the page never needs, would load zod.
import type { Backup, BackupRestore } from '@motoservice/contracts';
import { canonicalCode, DEVICE_NAME_MAX_LENGTH, SETUP_CODE_GROUPS } from '@motoservice/domain';
import { fill, formatDateTime, formatFileSize, plural, ru } from '@motoservice/i18n';
import { Alert, Button, Field, Input, Radio, Select } from '@motoservice/ui';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ACCESS_KEY } from '../api/auth.ts';
import { isRefusal, ServerResponseError, ServerUnreachableError } from '../api/client.ts';
import {
  restoreAtSetup,
  setupBackupsList,
  setupBackupsQuery,
  setupQuery,
  setupStateNow,
  uploadBackupAtSetup,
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

/** The restore this page asks for, upload and all, while it is under way. */
const RESTORING_KEY = ['setup', 'restoring'] as const;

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
  // Back to the setup would leave the upload going, and the restore it asks for after it.
  const busy = useIsMutating({ mutationKey: RESTORING_KEY }) > 0;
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
          ) : (
            <>
              {list.data.backups.length === 0 && <p className="text-sm">{text.none}</p>}
              <RestoreForm
                backups={list.data.backups}
                safeMode={safeMode}
                timeZone={timeZone}
                onRestarting={(message) =>
                  // The latest restore as the list gave it when the server took this one.
                  setRestart({ message, since: lastRestore?.at ?? null })
                }
              />
              {list.data.backups.length === 0 && (
                <div className="space-y-3 border-t pt-4">
                  <p className="text-sm text-muted-foreground">{text.copyInstead}</p>
                  <Button
                    variant="outline"
                    disabled={list.isFetching}
                    onClick={() => void list.refetch()}
                  >
                    {text.refresh}
                  </Button>
                </div>
              )}
            </>
          )}
          {onBack !== undefined && (
            <div className="border-t pt-4">
              <Button variant="outline" disabled={busy} onClick={onBack}>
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
  readonly file?: string;
}

/** Where the backup to restore is: in the server's backups folder, or in a file on this PC. */
type Source = 'server' | 'file';

/** What the form is doing: sending the file, then asking for the restore. */
type Step =
  | { readonly kind: 'sending'; readonly sent: number; readonly total: number }
  | { readonly kind: 'restoring' };

/** A restore asked for with CODE, for this PC named DEVICE_NAME, of the backup FROM. */
interface Asked {
  readonly code: string;
  readonly deviceName: string;
  readonly from:
    | { readonly kind: 'server'; readonly backup: Backup }
    | { readonly kind: 'file'; readonly file: File };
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
  // A backup this page uploaded is on the server from then on, though the list may not say so yet.
  const [uploaded, setUploaded] = useState<Backup | null>(null);
  const kept =
    uploaded === null || backups.some(({ name }) => name === uploaded.name)
      ? backups
      : [uploaded, ...backups];
  const [source, setSource] = useState<Source>('server');
  // A server with no backup has only the file to offer.
  const from: Source = kept.length === 0 ? 'file' : source;
  const [backupName, setBackupName] = useState(kept[0]?.name ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [code, setCode] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [mistakes, setMistakes] = useState<Mistakes>({});
  // Counts the checks that found mistakes, each of which moves the focus to the first of them.
  const [checks, setChecks] = useState(0);
  const [step, setStep] = useState<Step | null>(null);
  const form = useRef<HTMLFormElement>(null);
  // One gone since the list was read leaves the newest chosen.
  const chosen = kept.find((backup) => backup.name === backupName) ?? kept[0];
  const restoring = useMutation({
    mutationKey: RESTORING_KEY,
    mutationFn: async (asked: Asked): Promise<Backup> => {
      let backup: Backup;
      if (asked.from.kind === 'file') {
        const total = asked.from.file.size;
        setStep({ kind: 'sending', sent: 0, total });
        ({ backup } = await uploadBackupAtSetup(asked.from.file, asked.code, (sent) => {
          setStep({ kind: 'sending', sent, total });
        }));
        // On the server now: should the restore be refused, it is there to choose, not to send again.
        setUploaded(backup);
        setBackupName(backup.name);
        setSource('server');
        setFile(null);
        void queryClient.invalidateQueries(setupBackupsQuery);
      } else {
        backup = asked.from.backup;
      }
      setStep({ kind: 'restoring' });
      await restoreAtSetup({
        code: asked.code,
        backup: backup.name,
        device: { name: asked.deviceName },
      });
      return backup;
    },
    onSuccess: (backup) => {
      const dateTime = formatDateTime(backup.createdAt, timeZone);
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
  const failure =
    restoring.error === null
      ? null
      : step?.kind === 'sending'
        ? uploadFailure(restoring.error)
        : restoreFailure(restoring.error);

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
          ...(from === 'file' && file === null && { file: text.fileRequired }),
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
        if (restoring.isPending) return;
        if (from === 'file') {
          if (file !== null) restoring.mutate({ code, deviceName, from: { kind: 'file', file } });
        } else if (chosen !== undefined) {
          restoring.mutate({ code, deviceName, from: { kind: 'server', backup: chosen } });
        }
      }}
    >
      <fieldset disabled={restoring.isPending} className="space-y-4">
        {kept.length > 0 && (
          <fieldset className="grid gap-1">
            <legend className="mb-1 text-sm font-medium">{text.source}</legend>
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <Radio
                name="source"
                checked={from === 'server'}
                onChange={() => {
                  setSource('server');
                  // The file field goes, and its file with it.
                  setFile(null);
                  setMistakes((before) => ({ ...before, file: undefined }));
                }}
              />
              {text.fromServer}
            </label>
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <Radio
                name="source"
                checked={from === 'file'}
                onChange={() => {
                  setSource('file');
                  // The file field comes back empty: no file chosen before goes unseen.
                  setFile(null);
                }}
              />
              {text.fromFile}
            </label>
          </fieldset>
        )}
        {from === 'server' ? (
          <Field label={text.backup}>
            {(control) => (
              <Select
                {...control}
                name="backup"
                value={chosen?.name}
                onChange={(event) => setBackupName(event.target.value)}
              >
                {kept.map((backup) => (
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
        ) : (
          <Field label={text.file} hint={text.fileHint} error={mistakes.file}>
            {(control) => (
              <Input
                {...control}
                type="file"
                name="file"
                accept=".gz,application/gzip"
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  // Chosen while the server had none, it stays chosen once one turns up there.
                  setSource('file');
                  setMistakes((before) => ({ ...before, file: undefined }));
                }}
                className="pl-0 file:mr-3 file:h-full file:border-0 file:border-r file:border-input file:bg-muted file:px-3 file:text-sm file:font-medium file:text-foreground"
              />
            )}
          </Field>
        )}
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
        {restoring.isPending && step?.kind === 'sending' && (
          <Sending sent={step.sent} total={step.total} />
        )}
        {restoring.isPending && step?.kind === 'restoring' && (
          <p role="status" className="text-sm text-muted-foreground">
            {ru.app.backups.restore.checking}
          </p>
        )}
        {failure !== null && <Alert variant="destructive">{failure}</Alert>}
        <div className="flex justify-end">
          <Button type="submit">
            {!restoring.isPending
              ? text.submit
              : step?.kind === 'sending'
                ? text.sending
                : text.submitting}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

/** How much of the file is sent and, once all of it is, that the server checks it. */
function Sending({ sent, total }: { readonly sent: number; readonly total: number }) {
  const text = ru.app.setup.restore;
  const done = sent >= total;
  const percent = done ? 100 : Math.floor((sent / total) * 100);
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-3 text-sm text-muted-foreground">
        <p role="status">{done ? text.checkingFile : text.sending}</p>
        {!done && <span aria-hidden="true">{fill(text.sent, { percent })}</span>}
      </div>
      <div
        role="progressbar"
        aria-label={text.sending}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-2 overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full bg-primary" style={{ width: `${percent}%` }} />
      </div>
    </div>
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
 * Why the server took no backup file in, or that the connection broke, so that it took none.
 * Nothing for a wrong code, which shows at its field, nor for what makes the gate ask again.
 */
function uploadFailure(error: Error): string | null {
  const text = ru.app.setup.restore;
  if (error instanceof ServerUnreachableError) return text.fileUnreachable;
  if (isRefusal(error, 'INVALID_SETUP_CODE')) return null;
  if (isRefusal(error, 'ALREADY_SET_UP') || isRefusal(error, 'SAFE_MODE')) return null;
  if (isRefusal(error, 'RATE_LIMITED')) {
    return plural(minutesToWait(error.retryAfterSeconds), ru.app.setup.rateLimited);
  }
  if (isRefusal(error, 'BACKUP_DAMAGED')) return text.fileDamaged;
  if (isRefusal(error, 'BACKUP_BEFORE_SETUP')) return ru.app.backups.restore.beforeSetup;
  if (isRefusal(error, 'BACKUP_TOO_NEW')) return ru.app.backups.restore.tooNew;
  if (isRefusal(error, 'BACKUP_NO_SPACE')) return text.fileNoSpace;
  if (isRefusal(error, 'BACKUP_EXISTS')) return text.fileExists;
  if (isRefusal(error, 'CONFLICT')) return null;
  if (error instanceof ServerResponseError && error.status === 503) {
    return ru.app.backups.restore.unavailable;
  }
  if (error instanceof ServerResponseError && error.status < 500) return text.fileRefused;
  return text.fileFailed;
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
  if (isRefusal(error, 'BACKUP_TOO_NEW')) return text.tooNew;
  if (isRefusal(error, 'BACKUP_NO_SPACE')) return text.noSpace;
  if (isRefusal(error, 'NOT_FOUND')) return text.notFound;
  if (error instanceof ServerResponseError && error.status === 503) return text.unavailable;
  if (error instanceof ServerResponseError && error.status < 500) return text.refused;
  return text.failed;
}
