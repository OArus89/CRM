import type { Session } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { Dialog } from '@motoservice/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { accessQuery, setAccess } from '../api/auth.ts';
import { isTransient, ServerUnreachableError } from '../api/client.ts';
import { setupQuery } from '../api/setup.ts';
import { FinishSetup } from '../setup/finish-setup.tsx';
import { RestoreAtSetup } from '../setup/restore-at-setup.tsx';
import { AuthPage, ConnectionScreen, Splash } from './auth-page.tsx';
import { SignInForm } from './sign-in-form.tsx';
import { forgetUserData, refreshUserData, SignedInContext, type SignedIn } from './signed-in.ts';

/** How often the page asks whether a server in safe mode has left it. */
const SAFE_MODE_POLL_MS = 5_000;

/**
 * What the browser shows by where it stands with the server (architecture §6, §10): the sign-in
 * screen, which also pairs a PC that isn't paired yet (§7.3), and says how to sign in to a new
 * server; signed in as the owner a new server made, with the default password, the screen that
 * finishes the setup; or, signed in, CHILDREN, the CRM. A server in safe mode, which found its
 * database damaged, offers only to sign in as that owner and restore a backup (architecture §15).
 *
 * A session that ends while the CRM is open, such as after a time unused, asks to sign in again
 * over the page, which keeps what was typed in it. A PC whose pairing ends, such as when the owner
 * revokes it, keeps nothing of the user's. Any request the server refuses for want of a session or
 * a paired device makes the gate ask again (main.tsx).
 */
export function AuthGate({ children }: { readonly children: ReactNode }) {
  const queryClient = useQueryClient();
  const access = useQuery(accessQuery);
  // Asked again every few seconds in safe mode, which ends once any PC restores a backup.
  const setup = useQuery({
    ...setupQuery,
    refetchInterval: (query) =>
      query.state.data?.safeMode === true || isTransient(query.state.error)
        ? SAFE_MODE_POLL_MS
        : false,
  });
  // Once safe mode ends, the page starts again, on the restored data.
  const safeModeSeen = useRef(false);
  const safeModeNow = setup.data?.safeMode;
  useEffect(() => {
    if (safeModeNow === true) safeModeSeen.current = true;
    else if (safeModeNow === false && safeModeSeen.current) window.location.reload();
  }, [safeModeNow]);
  // The session the CRM runs in: it stays while a new one is asked for over the page.
  const [shell, setShell] = useState<Session | null>(null);
  const answer = access.data;
  // Signed in with the default password: nothing but finishing the setup, or restoring a backup.
  const firstRun = answer?.kind === 'signed-in' && answer.session.passwordChangeRequired === true;
  if (answer?.kind === 'signed-in' && !firstRun && answer.session !== shell) {
    setShell(answer.session);
  }
  if ((answer?.kind === 'unpaired' || firstRun) && shell !== null) setShell(null);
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
  const unreachable =
    access.error instanceof ServerUnreachableError || setup.error instanceof ServerUnreachableError;

  if (answer?.kind === 'safe-mode' || setup.data?.safeMode === true) {
    // Only the owner the empty database holds signs in there, with the default password.
    return firstRun ? (
      <RestoreAtSetup safeMode />
    ) : (
      <SignInPage variant="safe-mode" unreachable={unreachable} />
    );
  }
  if (firstRun) return <FirstRun session={answer.session} />;
  if (signedIn !== null && answer !== undefined) {
    return (
      <SignedInContext value={signedIn}>
        {/* Another user signing in over the page gets a page of their own. */}
        <Fragment key={signedIn.session.user.id}>{children}</Fragment>
        <SessionEndedDialog open={answer.kind === 'signed-out'} userId={signedIn.session.user.id} />
      </SignedInContext>
    );
  }
  if (answer?.kind === 'signed-out' || answer?.kind === 'unpaired') {
    // Whether the server is new, or in safe mode, decides what the page says: it waits to know.
    if (setup.data === undefined) {
      return setup.isError ? <ConnectionScreen error={setup.error} /> : <Splash />;
    }
    return (
      <SignInPage variant={setup.data.needed ? 'new-server' : 'usual'} unreachable={unreachable} />
    );
  }
  return access.isError ? <ConnectionScreen error={access.error} /> : <Splash />;
}

/**
 * The sign-in screen, which pairs a PC that isn't paired yet (architecture §7.3). On a new server,
 * it says to sign in as admin, with the password admin; in safe mode, that signing in so is how to
 * restore a backup.
 */
function SignInPage({
  variant,
  unreachable,
}: {
  readonly variant: 'usual' | 'new-server' | 'safe-mode';
  readonly unreachable: boolean;
}) {
  const queryClient = useQueryClient();
  const restore = ru.app.setup.restore;
  return (
    <AuthPage
      title={variant === 'safe-mode' ? restore.safeModeHeading : ru.app.auth.signIn.heading}
      unreachable={unreachable}
    >
      {variant === 'safe-mode' && (
        <div className="space-y-2 text-sm">
          <p>{restore.safeModeIntro}</p>
          <p className="text-muted-foreground">{restore.safeModeSignIn}</p>
        </div>
      )}
      {variant === 'new-server' && (
        <p className="text-sm text-muted-foreground">{ru.app.auth.signIn.defaultOwner}</p>
      )}
      <SignInForm
        onSignedIn={(session) => void setAccess(queryClient, { kind: 'signed-in', session })}
      />
    </AuthPage>
  );
}

/**
 * The owner a new server made, signed in with the default password (architecture §6, First run):
 * finishing the setup, or, on a server that replaces another, restoring a backup in its place
 * (architecture §15), until the PC goes back to the setup.
 */
function FirstRun({ session }: { readonly session: Session }) {
  const [restoring, setRestoring] = useState(false);
  return restoring ? (
    <RestoreAtSetup safeMode={false} onBack={() => setRestoring(false)} />
  ) : (
    <FinishSetup session={session} onRestore={() => setRestoring(true)} />
  );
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
