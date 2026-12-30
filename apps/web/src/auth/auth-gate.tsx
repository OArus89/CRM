import type { Session } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { Dialog } from '@motoservice/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Fragment, useCallback, useMemo, useState, type ReactNode } from 'react';
import { ACCESS_KEY, accessQuery, type Access } from '../api/auth.ts';
import { ServerUnreachableError } from '../api/client.ts';
import { setupQuery } from '../api/setup.ts';
import { RecoveryCodeScreen, type FinishedSetup } from '../setup/recovery-code-screen.tsx';
import { SetupWizard } from '../setup/setup-wizard.tsx';
import { AuthPage, ConnectionScreen, Splash } from './auth-page.tsx';
import { SignInForm } from './sign-in-form.tsx';
import { forgetUserData, SignedInContext, type SignedIn } from './signed-in.ts';

/**
 * What the browser shows by where it stands with the server (architecture §6, §10): the setup
 * wizard on a server that waits for its setup, a screen for a PC that isn't paired, the sign-in
 * screen, or, signed in, CHILDREN, the CRM.
 *
 * A session that ends while the CRM is open, such as after a time unused, asks to sign in again
 * over the page, which keeps what was typed in it. Any request the server refuses for want of a
 * session or a paired device makes the gate ask again (main.tsx).
 */
export function AuthGate({ children }: { readonly children: ReactNode }) {
  const queryClient = useQueryClient();
  const access = useQuery(accessQuery);
  const [finished, setFinished] = useState<FinishedSetup | null>(null);
  // The session the CRM runs in: it stays while a new one is asked for over the page.
  const [shell, setShell] = useState<Session | null>(null);
  const answer = access.data;
  if (answer?.kind === 'signed-in' && answer.session !== shell) setShell(answer.session);

  const signedOut = useCallback(() => {
    setShell(null);
    forgetUserData(queryClient);
    queryClient.setQueryData<Access>(ACCESS_KEY, { kind: 'signed-out' });
  }, [queryClient]);
  const signedIn = useMemo<SignedIn | null>(
    () => (shell === null ? null : { session: shell, signedOut }),
    [shell, signedOut],
  );
  const unreachable = access.error instanceof ServerUnreachableError;

  if (finished !== null) {
    return <RecoveryCodeScreen setup={finished} onDone={() => setFinished(null)} />;
  }
  if (answer?.kind === 'unpaired') {
    return <UnpairedGate unreachable={unreachable} onSetUp={setFinished} />;
  }
  if (signedIn !== null && answer !== undefined) {
    return (
      <SignedInContext value={signedIn}>
        {/* Another user signing in over the page gets a page of their own. */}
        <Fragment key={signedIn.session.user.id}>{children}</Fragment>
        <SessionEndedDialog open={answer.kind === 'signed-out'} userId={signedIn.session.user.id} />
      </SignedInContext>
    );
  }
  if (answer?.kind === 'signed-out') {
    return (
      <AuthPage title={ru.app.auth.signIn.heading} unreachable={unreachable}>
        <SignInForm
          onSignedIn={(session) =>
            queryClient.setQueryData<Access>(ACCESS_KEY, { kind: 'signed-in', session })
          }
        />
      </AuthPage>
    );
  }
  return access.isError ? <ConnectionScreen /> : <Splash />;
}

/** A PC that isn't paired: the setup wizard, if the server waits for its setup. */
function UnpairedGate({
  unreachable,
  onSetUp,
}: {
  readonly unreachable: boolean;
  readonly onSetUp: (setup: FinishedSetup) => void;
}) {
  const setup = useQuery(setupQuery);
  if (setup.data?.needed === true) return <SetupWizard onSetUp={onSetUp} />;
  if (setup.data !== undefined) {
    return (
      <AuthPage
        title={ru.app.auth.unpaired.heading}
        unreachable={unreachable || setup.error instanceof ServerUnreachableError}
      >
        <p>{ru.app.auth.unpaired.body}</p>
        <p className="text-muted-foreground">{ru.app.auth.unpaired.howTo}</p>
      </AuthPage>
    );
  }
  return setup.isError ? <ConnectionScreen /> : <Splash />;
}

/** Signing in again over the page, which stays as it was. */
function SessionEndedDialog({ open, userId }: { readonly open: boolean; readonly userId: string }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  return (
    <Dialog open={open} label={ru.app.auth.sessionEnded.heading}>
      <div className="space-y-4 p-6">
        <h2 className="text-lg font-semibold">{ru.app.auth.sessionEnded.heading}</h2>
        <p className="text-sm text-muted-foreground">{ru.app.auth.sessionEnded.body}</p>
        {open && (
          <SignInForm
            onSignedIn={(session) => {
              if (session.user.id !== userId) {
                forgetUserData(queryClient);
                void router.navigate({ to: '/' });
              }
              queryClient.setQueryData<Access>(ACCESS_KEY, { kind: 'signed-in', session });
            }}
          />
        )}
      </div>
    </Dialog>
  );
}
