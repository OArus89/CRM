import type { Session } from '@motoservice/contracts';
import type { QueryClient } from '@tanstack/react-query';
import { createContext, use } from 'react';
import { ACCESS_KEY } from '../api/auth.ts';

/** The session the page runs in, and what to call once it is ended on purpose. */
export interface SignedIn {
  readonly session: Session;
  /** The server ended the session: the sign-in screen replaces the page. */
  readonly signedOut: () => void;
}

export const SignedInContext = createContext<SignedIn | null>(null);

/** The session the page runs in. Only what the sign-in gate shows once signed in may call it. */
export function useSignedIn(): SignedIn {
  const signedIn = use(SignedInContext);
  if (signedIn === null) throw new Error('useSignedIn is called outside the sign-in gate');
  return signedIn;
}

/** Queries whose answers are the same for anyone: where the browser stands, setup, meta. */
const PUBLIC_QUERIES: ReadonlySet<unknown> = new Set([ACCESS_KEY[0], 'setup', 'meta']);

/**
 * Drops what the server told the last user, so that the next one never sees it. Public queries
 * stay, also because the gate may be showing them.
 */
export function forgetUserData(queryClient: QueryClient): void {
  queryClient.removeQueries({ predicate: ({ queryKey }) => !PUBLIC_QUERIES.has(queryKey[0]) });
}

/**
 * Asks again for what the user's pages show, such as once they sign in again over the page:
 * what failed while the session was gone isn't retried by itself (main.tsx).
 */
export function refreshUserData(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    predicate: ({ queryKey }) => !PUBLIC_QUERIES.has(queryKey[0]),
  });
}
