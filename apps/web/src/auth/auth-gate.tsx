import type { Session } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { Dialog } from '@motoservice/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { accessQuery, setAccess } from '../api/auth.ts';
import { ServerUnreachableError } from '../api/client.ts';
import { setupQuery } from '../api/setup.ts';
import {
  RecoveryCodeScreen,
  type FinishedSetup,
  type SentSetup,
} from '../setup/recovery-code-screen.tsx';
import { RestoreAtSetup } from '../setup/restore-at-setup.tsx';
import { SetupWizard } from '../setup/setup-wizard.tsx';
import { PairForm } from './pair-form.tsx';
import { AuthPage, ConnectionScreen, Splash } from './auth-page.tsx';
import { SignInForm } from './sign-in-form.tsx';
import { forgetUserData, refreshUserData, SignedInContext, type SignedIn } from './signed-in.ts';

/**
 * What the browser shows by where it stands with the server (architecture §6, §10): the setup
 * wizard on a server that waits for its setup, a screen for a PC that isn't paired, the sign-in
 * screen, or, signed in, CHILDREN, the CRM. A server in safe mode, which found its database
 * damaged, gets the page that restores a backup in place of all of them (architecture §15).
 *
 * A session that ends while the CRM is open, such as after a time unused, asks to sign in again
 * over the page, which keeps what was typed in it. A PC whose pairing ends, such as when the owner
 * revokes it, keeps nothing of the user's. Any request the server refuses for want of a session or
 * a paired device makes the gate ask again (main.tsx).
 */
export function AuthGate({ children }: { readonly children: ReactNode }) {
  const queryClient = useQueryClient();
  const access = useQuery(accessQuery);
  // A setup that went through, kept here so that no screen change loses its recovery code. The
  // code shows once the PC's session works, whoever asked: the wizard, or the gate's own query.
  const [sent, setSent] = useState<SentSetup | null>(null);
  const [finished, setFinished] = useState<FinishedSetup | null>(null);
  // The session the CRM runs in: it stays while a new one is asked for over the page.
  const [shell, setShell] = useState<Session | null>(null);
  const answer = access.data;
  if (sent !== null && answer?.kind === 'signed-in') {
    setFinished({ ...sent, login: answer.session.user.login });
    setSent(null);
  }
  if (answer?.kind === 'signed-in' && answer.session !== shell) setShell(answer.session);
  if (answer?.kind === 'unpaired' && shell !== null) setShell(null);
  // Nor does the cache keep anything of the user's once the PC is no longer paired.
  useEffect(() => {
    if (answer?.kind === 'unpaired') forgetUserData(queryClient);
  }, [answer?.kind, queryClient]);

  const signedOut = useCallback(() => {
    // Signed out first, so that the shell, once gone, isn't taken up again from the old answer.
    void setAccess(queryClient, { kind: 'signed-out' }).then(() => {
      setShell(null);
      forgetUserData(queryClient);
    });
  }, [queryClient]);
  const signedIn = useMemo<SignedIn | null>(
    () => (shell === null ? null : { session: shell, signedOut }),
    [shell, signedOut],
  );
  const unreachable = access.error instanceof ServerUnreachableError;

  if (answer?.kind === 'safe-mode') return <RestoreAtSetup safeMode />;
  if (finished !== null) {
    return <RecoveryCodeScreen setup={finished} onDone={() => setFinished(null)} />;
  }
  if (answer?.kind === 'unpaired') {
    return <UnpairedGate unreachable={unreachable} sent={sent} onSent={setSent} />;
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
          onSignedIn={(session) => void setAccess(queryClient, { kind: 'signed-in', session })}
        />
      </AuthPage>
    );
  }
  return access.isError ? <ConnectionScreen error={access.error} /> : <Splash />;
}

/** A PC that isn't paired: the setup wizard, if the server waits for its setup. */
function UnpairedGate({
  unreachable,
  sent,
  onSent,
}: {
  readonly unreachable: boolean;
  readonly sent: SentSetup | null;
  readonly onSent: (setup: SentSetup | null) => void;
}) {
  const queryClient = useQueryClient();
  const setup = useQuery(setupQuery);
  // In place of the setup, on a server that replaces another, until the PC goes back to it.
  const [restoring, setRestoring] = useState(false);
  if (setup.data?.safeMode === true) return <RestoreAtSetup safeMode />;
  if (setup.data?.needed === true && restoring && sent === null) {
    return <RestoreAtSetup safeMode={false} onBack={() => setRestoring(false)} />;
  }
  if (setup.data?.needed === true) {
    return <SetupWizard sent={sent} onSent={onSent} onRestore={() => setRestoring(true)} />;
  }
  if (setup.data !== undefined) {
    return (
      <AuthPage
        title={ru.app.auth.unpaired.heading}
        unreachable={unreachable || setup.error instanceof ServerUnreachableError}
      >
        <p>{ru.app.auth.unpaired.body}</p>
        <p className="text-muted-foreground">{ru.app.auth.unpaired.howTo}</p>
        {/* Paired, the PC has no session yet: the sign-in screen comes next. */}
        <PairForm onPaired={() => void setAccess(queryClient, { kind: 'signed-out' })} />
      </AuthPage>
    );
  }
  return setup.isError ? <ConnectionScreen error={setup.error} /> : <Splash />;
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
              const sameUser = session.user.id === userId;
              if (!sameUser) {
                forgetUserData(queryClient);
                void router.navigate({ to: '/' });
              }
              void setAccess(queryClient, { kind: 'signed-in', session }).then(() => {
                // Back on the same page: what failed while the session was gone is asked again.
                if (sameUser) refreshUserData(queryClient);
              });
            }}
          />
        )}
      </div>
    </Dialog>
  );
}
