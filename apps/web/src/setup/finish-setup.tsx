// Types only from contracts: its zod schemas, which the page never needs, would load zod.
import type { Session, SetupFinishRequest } from '@motoservice/contracts';
import {
  isValidLogin,
  LOGIN_MAX_LENGTH,
  NAME_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '@motoservice/domain';
import { ru } from '@motoservice/i18n';
import { Alert, Button, Field, Input, Select } from '@motoservice/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ACCESS_KEY, setAccess } from '../api/auth.ts';
import { isRefusal, ServerUnreachableError } from '../api/client.ts';
import { finishSetup, SETUP_KEY, setupBackupsQuery } from '../api/setup.ts';
import { AuthPage } from '../auth/auth-page.tsx';
import { LastRestoreFailed } from './restore-at-setup.tsx';
import { browserTimeZone, timeZoneOptions } from './time-zones.ts';

interface Draft {
  readonly workshopName: string;
  readonly timezone: string;
  readonly displayName: string;
  readonly login: string;
  readonly password: string;
  readonly passwordAgain: string;
}

type FieldName = keyof Draft;
type Mistakes = Partial<Record<FieldName, string>>;

const FIELDS: readonly FieldName[] = [
  'workshopName',
  'timezone',
  'displayName',
  'login',
  'password',
  'passwordAgain',
];

/**
 * Finishing the setup of a new server (AUTH-005, architecture §6, First run): the owner the server
 * made, signed in as admin with the default password, chooses their own, and may rename the
 * workshop, change its time zone (the browser's own suggested), and their name and login, which
 * start as the SESSION gives them. What was typed stays, whatever the server answers, until it goes
 * through. ON_RESTORE offers to restore a backup instead, as a server that replaces another does
 * (architecture §15).
 */
export function FinishSetup({
  session,
  onRestore,
}: {
  readonly session: Session;
  readonly onRestore: () => void;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft>(() => ({
    workshopName: session.workshop?.name ?? '',
    timezone: browserTimeZone(),
    displayName: session.user.displayName,
    login: session.user.login,
    password: '',
    passwordAgain: '',
  }));
  const [mistakes, setMistakes] = useState<Mistakes>({});
  // Counts the checks that found mistakes, each of which moves the focus to the first of them, so
  // that the keyboard goes where it is needed. Typing, which clears a mistake, moves nothing.
  const [checks, setChecks] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const finishing = useMutation({
    mutationFn: (body: SetupFinishRequest) => finishSetup(body),
    onSuccess: async (finished) => {
      await setAccess(queryClient, { kind: 'signed-in', session: finished });
      void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
    },
    onError: (error) => {
      if (isRefusal(error, 'CONFLICT')) {
        setMistakes({ login: ru.app.setup.owner.loginTaken });
        setChecks((count) => count + 1);
      }
      // Finished meanwhile, or restored: the gate asks again where this PC stands.
      if (isRefusal(error, 'ALREADY_SET_UP')) {
        void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
        void queryClient.invalidateQueries({ queryKey: ACCESS_KEY });
      }
    },
  });

  useEffect(() => {
    if (checks > 0) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [checks]);

  const zones = useMemo(() => timeZoneOptions(draft.timezone), [draft.timezone]);
  const failure = finishing.error === null ? undefined : finishFailure(finishing.error);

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
      <p className="text-sm text-muted-foreground">{ru.app.setup.intro}</p>
      <form
        ref={form}
        noValidate
        className="space-y-6"
        onSubmit={(event) => {
          event.preventDefault();
          const found = mistakesIn(draft);
          setMistakes(found);
          if (Object.keys(found).length > 0) {
            setChecks((count) => count + 1);
            return;
          }
          if (finishing.isPending) return;
          finishing.mutate({
            workshop: { name: draft.workshopName, timezone: draft.timezone },
            owner: {
              displayName: draft.displayName,
              login: draft.login,
              password: draft.password,
            },
          });
        }}
      >
        <fieldset disabled={finishing.isPending} className="space-y-6">
          <fieldset className="space-y-4">
            <legend className="mb-2 text-lg font-semibold">{ru.app.setup.owner.title}</legend>
            <p className="text-sm text-muted-foreground">{ru.app.setup.owner.intro}</p>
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
                  autoFocus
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
            <Field label={ru.app.setup.owner.displayName} error={mistakes.displayName}>
              {(control) => (
                <Input
                  {...control}
                  {...bound('displayName')}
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
          </fieldset>
          <fieldset className="space-y-4">
            <legend className="mb-2 text-lg font-semibold">{ru.app.setup.workshop.title}</legend>
            <Field label={ru.app.setup.workshop.name} error={mistakes.workshopName}>
              {(control) => (
                <Input
                  {...control}
                  {...bound('workshopName')}
                  autoComplete="organization"
                  maxLength={NAME_MAX_LENGTH}
                />
              )}
            </Field>
            <Field label={ru.app.setup.workshop.timezone} hint={ru.app.setup.workshop.timezoneHint}>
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
          </fieldset>
          {failure !== undefined && <Alert variant="destructive">{failure}</Alert>}
          <div className="flex justify-end">
            <Button type="submit">
              {finishing.isPending ? ru.app.setup.submitting : ru.app.setup.submit}
            </Button>
          </div>
        </fieldset>
      </form>
      <div className="space-y-3 border-t pt-4">
        <FailedRestore />
        <p className="text-sm text-muted-foreground">{ru.app.setup.restore.offer}</p>
        <Button variant="outline" disabled={finishing.isPending} onClick={onRestore}>
          {ru.app.setup.restore.start}
        </Button>
      </div>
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

function mistakesIn(draft: Draft): Mistakes {
  const found: Mistakes = {};
  for (const field of FIELDS) {
    const mistake = mistakeIn(draft, field);
    if (mistake !== undefined) found[field] = mistake;
  }
  return found;
}

function mistakeIn(draft: Draft, field: FieldName): string | undefined {
  switch (field) {
    case 'workshopName':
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
 * What to say when finishing the setup didn't go through. Nothing for a login taken, which shows at
 * its field, nor once the setup is finished, as after a lost answer: the gate asks again.
 */
function finishFailure(error: Error): string | undefined {
  if (isRefusal(error, 'CONFLICT') || isRefusal(error, 'ALREADY_SET_UP')) return undefined;
  if (error instanceof ServerUnreachableError) return ru.app.setup.unreachable;
  if (isRefusal(error, 'SETUP_IN_PROGRESS')) return ru.app.setup.inProgress;
  if (isRefusal(error, 'VALIDATION_FAILED')) return ru.app.setup.rejected;
  return ru.app.setup.failed;
}
