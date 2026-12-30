import type { Session } from '@motoservice/contracts';
import { plural, ru } from '@motoservice/i18n';
import { Alert, Button, Field, Input } from '@motoservice/ui';
import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { signIn } from '../api/auth.ts';
import { isRefusal, ServerUnreachableError } from '../api/client.ts';

/**
 * Login and password (AUTH-001). Only the server's yes signs the user in: each refusal, and a
 * lost connection, says what happened, and the login typed stays.
 */
export function SignInForm({ onSignedIn }: { readonly onSignedIn: (session: Session) => void }) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [missing, setMissing] = useState<{ login?: boolean; password?: boolean }>({});
  const passwordField = useRef<HTMLInputElement>(null);
  const signingIn = useMutation({
    mutationFn: signIn,
    onSuccess: onSignedIn,
    onError: (error) => {
      if (isRefusal(error, 'INVALID_CREDENTIALS')) {
        setPassword('');
        passwordField.current?.focus();
      }
    },
  });

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const empty = { login: login.trim() === '', password: password === '' };
        setMissing(empty);
        if (empty.login || empty.password || signingIn.isPending) return;
        signingIn.mutate({ login, password });
      }}
    >
      <Field
        label={ru.app.auth.signIn.login}
        error={missing.login === true ? ru.app.form.required : undefined}
      >
        {(control) => (
          <Input
            {...control}
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={128}
            value={login}
            onChange={(event) => setLogin(event.target.value)}
          />
        )}
      </Field>
      <Field
        label={ru.app.auth.signIn.password}
        error={missing.password === true ? ru.app.form.required : undefined}
      >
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
      {signingIn.error !== null && (
        <Alert variant="destructive">{signInFailure(signingIn.error)}</Alert>
      )}
      <Button type="submit" className="w-full" disabled={signingIn.isPending}>
        {signingIn.isPending ? ru.app.auth.signIn.submitting : ru.app.auth.signIn.submit}
      </Button>
    </form>
  );
}

function signInFailure(error: Error): string {
  if (error instanceof ServerUnreachableError) return ru.app.auth.signIn.unreachable;
  if (isRefusal(error, 'INVALID_CREDENTIALS')) return ru.app.auth.signIn.invalid;
  if (isRefusal(error, 'RATE_LIMITED')) {
    return plural(minutesToWait(error.retryAfterSeconds), ru.app.auth.signIn.rateLimited);
  }
  return ru.app.auth.signIn.failed;
}

/** Whole minutes, at least one, for a wait the server gave in seconds, if it did. */
export function minutesToWait(seconds: number | undefined): number {
  return Math.max(1, Math.ceil((seconds ?? 60) / 60));
}
