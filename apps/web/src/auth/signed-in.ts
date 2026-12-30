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

/** Drops what the server told the last user, so that the next one never sees it. */
export function forgetUserData(queryClient: QueryClient): void {
  queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== ACCESS_KEY[0] });
}
