// Types only from contracts: its zod schemas, which the page never needs, would load zod.
import type { SetupRequest } from '@motoservice/contracts';
import {
  canonicalCode,
  DEVICE_NAME_MAX_LENGTH,
  isValidLogin,
  LOGIN_MAX_LENGTH,
  NAME_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  SETUP_CODE_GROUPS,
} from '@motoservice/domain';
import { fill, plural, ru } from '@motoservice/i18n';
import { Alert, Button, Field, Input, Select } from '@motoservice/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ACCESS_KEY, currentSession, setAccess } from '../api/auth.ts';
import { endsSession, isRefusal, ServerUnreachableError } from '../api/client.ts';
import { setUp, setupBackupsQuery, setupQuery } from '../api/setup.ts';
import { AuthPage } from '../auth/auth-page.tsx';
import { minutesToWait } from '../auth/sign-in-form.tsx';
import type { SentSetup } from './recovery-code-screen.tsx';
import { LastRestoreFailed } from './restore-at-setup.tsx';
import { browserTimeZone, timeZoneOptions } from './time-zones.ts';
import { typedCode } from './typed-code.ts';

interface Draft {
  readonly code: string;
  readonly workshopName: string;
  readonly timezone: string;
  readonly deviceName: string;
  readonly displayName: string;
  readonly login: string;
  readonly password: string;
  readonly passwordAgain: string;
}

type FieldName = keyof Draft;
type Mistakes = Partial<Record<FieldName, string>>;

const STEPS: readonly { readonly title: string; readonly fields: readonly FieldName[] }[] = [
  { title: ru.app.setup.code.title, fields: ['code'] },
  { title: ru.app.setup.workshop.title, fields: ['workshopName', 'timezone', 'deviceName'] },
  {
    title: ru.app.setup.owner.title,
    fields: ['displayName', 'login', 'password', 'passwordAgain'],
  },
];

/** Another setup replaced this one before the PC used it: the PC's cookies are no longer good. */
class SupersededError extends Error {
  constructor() {
    super('Another setup replaced this one before the PC used it');
    this.name = 'SupersededError';
  }
}

/**
 * Setting up a new server (AUTH-005, architecture §6, First run), in three steps: the setup code;
 * the workshop, its time zone (the browser's own suggested) and a name for this PC; the owner.
 * Every step keeps what was typed, whatever the server answers, until the setup goes through.
 *
 * SENT is the setup that went through, which the gate keeps (ON_SENT) until the PC's session
 * works: a retry then only asks for the session again, so that a lost answer to that request
 * never sends the setup again, and the fields stay as they were sent.
 *
 * Its first step offers, by ON_RESTORE, to restore a backup instead, as a server that replaces
 * another does (architecture §15).
 */
export function SetupWizard({
  sent,
  onSent,
  onRestore,
}: {
  readonly sent: SentSetup | null;
  readonly onSent: (setup: SentSetup | null) => void;
  readonly onRestore: () => void;
}) {
  const queryClient = useQueryClient();
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<Draft>(() => ({
    code: '',
    workshopName: '',
    timezone: browserTimeZone(),
    deviceName: '',
    displayName: '',
    login: '',
    password: '',
    passwordAgain: '',
  }));
  const [mistakes, setMistakes] = useState<Mistakes>({});
  // Counts the checks that found mistakes, each of which moves the focus to the first of them, so
  // that the keyboard goes where it is needed. Typing, which clears a mistake, moves nothing.
  const [checks, setChecks] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const settingUp = useMutation({
    mutationFn: async (body: SetupRequest) => {
      if (sent === null) {
        const { recoveryCode } = await setUp(body);
        onSent({
          recoveryCode,
          workshopName: body.workshop.name.trim(),
          timezone: body.workshop.timezone,
          at: Date.now(),
        });
      }
      // The PC's first request with what it got. It ends the setup's pending stage, so that the
      // code is spent, and shows that the browser kept this answer's cookies, which go with the
      // recovery code it carries (architecture §6).
      try {
        return await currentSession();
      } catch (error) {
        if (!endsSession(error)) throw error;
        onSent(null);
        throw new SupersededError();
      }
    },
    // The gate shows the recovery code once it learns the session works.
    onSuccess: (session) => setAccess(queryClient, { kind: 'signed-in', session }),
    onError: (error) => {
      if (isRefusal(error, 'INVALID_SETUP_CODE')) {
        setStep(0);
        setMistakes({ code: ru.app.setup.code.wrong });
        setChecks((count) => count + 1);
      }
      // Set up meanwhile, and used: the gate asks again where this PC stands.
      if (isRefusal(error, 'ALREADY_SET_UP')) {
        void queryClient.invalidateQueries(setupQuery);
        void queryClient.invalidateQueries({ queryKey: ACCESS_KEY });
      }
    },
  });

  useEffect(() => {
    if (checks > 0) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [checks]);

  const zones = useMemo(() => timeZoneOptions(draft.timezone), [draft.timezone]);
  const current = STEPS[step] ?? STEPS[0];
  const last = step === STEPS.length - 1;
  const failure =
    settingUp.error === null ? undefined : setupFailure(settingUp.error, sent !== null);

  function update(field: FieldName, value: string) {
    setDraft((before) => ({ ...before, [field]: value }));
    setMistakes((before) => {
      const after = { ...before };
      delete after[field];
      return after;
    });
  }

  /** The props of the control for FIELD in its Field. */
  function bound(field: FieldName) {
    return {
      name: field,
      value: draft[field],
      onChange: (event: { target: { value: string } }) => update(field, event.target.value),
    };
  }

  return (
    <AuthPage title={ru.app.setup.heading}>
      <div>
        <p className="text-sm text-muted-foreground">
          {fill(ru.app.setup.step, { step: step + 1, total: STEPS.length })}
        </p>
        <h2 className="text-lg font-semibold">{current?.title}</h2>
      </div>
      <form
        ref={form}
        noValidate
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const found = mistakesIn(draft, current?.fields ?? []);
          setMistakes(found);
          if (Object.keys(found).length > 0) {
            setChecks((count) => count + 1);
            return;
          }
          if (!last) {
            setStep(step + 1);
            return;
          }
          if (settingUp.isPending) return;
          settingUp.mutate({
            code: draft.code,
            workshop: { name: draft.workshopName, timezone: draft.timezone },
            owner: {
              displayName: draft.displayName,
              login: draft.login,
              password: draft.password,
            },
            device: { name: draft.deviceName },
          });
        }}
      >
        <fieldset disabled={settingUp.isPending} className="space-y-4">
          {/* Sent, the setup went through as it was: what it was sent with can't change. */}
          <fieldset disabled={sent !== null} className="space-y-4">
            {step === 0 && (
              <>
                <p className="text-sm text-muted-foreground">{ru.app.setup.code.intro}</p>
                <Field
                  label={ru.app.setup.code.label}
                  hint={ru.app.setup.code.hint}
                  error={mistakes.code}
                >
                  {(control) => (
                    <Input
                      {...control}
                      {...bound('code')}
                      onChange={(event) =>
                        update('code', typedCode(event.target.value, SETUP_CODE_GROUPS))
                      }
                      autoFocus
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      className="font-mono text-lg tracking-widest"
                    />
                  )}
                </Field>
              </>
            )}
            {step === 1 && (
              <>
                <Field label={ru.app.setup.workshop.name} error={mistakes.workshopName}>
                  {(control) => (
                    <Input
                      {...control}
                      {...bound('workshopName')}
                      autoFocus
                      autoComplete="organization"
                      maxLength={NAME_MAX_LENGTH}
                    />
                  )}
                </Field>
                <Field
                  label={ru.app.setup.workshop.timezone}
                  hint={ru.app.setup.workshop.timezoneHint}
                >
                  {(control) => (
                    <Select {...control} {...bound('timezone')}>
                      {zones.map(({ zone, label }) => (
                        <option key={zone} value={zone}>
                          {label}
                        </option>
                      ))}
                    </Select>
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
                      {...bound('deviceName')}
                      autoComplete="off"
                      maxLength={DEVICE_NAME_MAX_LENGTH}
                    />
                  )}
                </Field>
              </>
            )}
            {step === 2 && (
              <>
                <p className="text-sm text-muted-foreground">{ru.app.setup.owner.intro}</p>
                <Field label={ru.app.setup.owner.displayName} error={mistakes.displayName}>
                  {(control) => (
                    <Input
                      {...control}
                      {...bound('displayName')}
                      autoFocus
                      autoComplete="name"
                      maxLength={NAME_MAX_LENGTH}
                    />
                  )}
                </Field>
                <Field
                  label={ru.app.setup.owner.login}
                  hint={ru.app.setup.owner.loginHint}
                  error={mistakes.login}
                >
                  {(control) => (
                    <Input
                      {...control}
                      {...bound('login')}
                      autoComplete="username"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={LOGIN_MAX_LENGTH}
                    />
                  )}
                </Field>
                <Field
                  label={ru.app.setup.owner.password}
                  hint={ru.app.setup.owner.passwordHint}
                  error={mistakes.password}
                >
                  {(control) => (
                    <Input
                      {...control}
                      {...bound('password')}
                      type="password"
                      autoComplete="new-password"
                      maxLength={PASSWORD_MAX_LENGTH}
                    />
                  )}
                </Field>
                <Field label={ru.app.setup.owner.passwordAgain} error={mistakes.passwordAgain}>
                  {(control) => (
                    <Input
                      {...control}
                      {...bound('passwordAgain')}
                      type="password"
                      autoComplete="new-password"
                      maxLength={PASSWORD_MAX_LENGTH}
                    />
                  )}
                </Field>
              </>
            )}
          </fieldset>
          {failure !== undefined && <Alert variant="destructive">{failure}</Alert>}
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
            {step > 0 ? (
              <Button variant="outline" disabled={sent !== null} onClick={() => setStep(step - 1)}>
                {ru.app.setup.back}
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit">
              {!last
                ? ru.app.setup.next
                : settingUp.isPending
                  ? ru.app.setup.submitting
                  : ru.app.setup.submit}
            </Button>
          </div>
        </fieldset>
      </form>
      {step === 0 && sent === null && (
        <div className="space-y-3 border-t pt-4">
          <FailedRestore />
          <p className="text-sm text-muted-foreground">{ru.app.setup.restore.offer}</p>
          <Button variant="outline" disabled={settingUp.isPending} onClick={onRestore}>
            {ru.app.setup.restore.start}
          </Button>
        </div>
      )}
    </AuthPage>
  );
}

/**
 * The latest restore, should it have failed: one asked for in place of the setup brings the PC
 * back here once the server is up again, and nothing else would say why.
 */
function FailedRestore() {
  const backups = useQuery(setupBackupsQuery);
  const [timeZone] = useState(browserTimeZone);
  const lastRestore = backups.data?.lastRestore ?? null;
  if (lastRestore === null || lastRestore.outcome !== 'failed') return null;
  return <LastRestoreFailed restore={lastRestore} timeZone={timeZone} />;
}

function mistakesIn(draft: Draft, fields: readonly FieldName[]): Mistakes {
  const found: Mistakes = {};
  for (const field of fields) {
    const mistake = mistakeIn(draft, field);
    if (mistake !== undefined) found[field] = mistake;
  }
  return found;
}

function mistakeIn(draft: Draft, field: FieldName): string | undefined {
  switch (field) {
    case 'code':
      return canonicalCode(draft.code, SETUP_CODE_GROUPS) === undefined
        ? ru.app.setup.code.incomplete
        : undefined;
    case 'workshopName':
    case 'deviceName':
    case 'displayName':
      return draft[field].trim() === '' ? ru.app.form.required : undefined;
    case 'timezone':
      return undefined;
    case 'login':
      if (draft.login.trim() === '') return ru.app.form.required;
      return isValidLogin(draft.login) ? undefined : ru.app.setup.invalidLogin;
    case 'password':
      return draft.password.length < PASSWORD_MIN_LENGTH
        ? ru.app.setup.passwordTooShort
        : undefined;
    case 'passwordAgain':
      return draft.passwordAgain === draft.password ? undefined : ru.app.setup.passwordMismatch;
  }
}

/**
 * What to say when the setup didn't go through, or, once SENT, when the request that checks its
 * session failed; a wrong code shows at its field instead.
 */
function setupFailure(error: Error, sent: boolean): string | undefined {
  if (isRefusal(error, 'INVALID_SETUP_CODE')) return undefined;
  if (error instanceof SupersededError) return ru.app.setup.superseded;
  if (sent) return ru.app.setup.unconfirmed;
  if (error instanceof ServerUnreachableError) return ru.app.setup.unreachable;
  if (isRefusal(error, 'RATE_LIMITED')) {
    return plural(minutesToWait(error.retryAfterSeconds), ru.app.setup.rateLimited);
  }
  if (isRefusal(error, 'SETUP_IN_PROGRESS')) return ru.app.setup.inProgress;
  if (isRefusal(error, 'VALIDATION_FAILED')) return ru.app.setup.rejected;
  return ru.app.setup.failed;
}
