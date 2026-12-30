import { ru } from '@motoservice/i18n';
import { Button, cn } from '@motoservice/ui';
import { useMutation } from '@tanstack/react-query';
import { LogOut } from 'lucide-react';
import { signOut } from '../api/auth.ts';
import { isRefusal } from '../api/client.ts';
import { useSignedIn } from './signed-in.ts';

/**
 * Who is signed in, and the sign-out button. Signing out shows the sign-in screen only once the server has
 * ended the session; a lost connection says so, and the user stays signed in.
 */
export function UserPanel({ className }: { readonly className?: string }) {
  const { session, signedOut } = useSignedIn();
  const signingOut = useMutation({
    mutationFn: signOut,
    onSuccess: signedOut,
    onError: (error) => {
      // The session had ended already: signed out all the same.
      if (isRefusal(error, 'UNAUTHENTICATED')) signedOut();
    },
  });
  return (
    <div className={cn('space-y-1 border-t pt-4', className)}>
      <p className="truncate px-3 text-sm font-medium">{session.user.displayName}</p>
      <Button
        variant="ghost"
        className="w-full justify-start px-3 text-muted-foreground"
        disabled={signingOut.isPending}
        onClick={() => signingOut.mutate()}
      >
        <LogOut aria-hidden="true" />
        {signingOut.isPending ? ru.app.auth.signOut.pending : ru.app.auth.signOut.action}
      </Button>
      {signingOut.isError && !isRefusal(signingOut.error, 'UNAUTHENTICATED') && (
        <p role="alert" className="px-3 text-sm text-destructive">
          {ru.app.auth.signOut.failed}
        </p>
      )}
    </div>
  );
}
