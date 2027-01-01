import type { Session, SignInRequest } from '@motoservice/contracts';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { api, call, callForNothing, isRefusal, isTransient } from './client.ts';

/** Where this browser stands with the server, which decides what the gate shows. */
export type Access =
  | { readonly kind: 'signed-in'; readonly session: Session }
  | { readonly kind: 'signed-out' }
  | { readonly kind: 'unpaired' }
  /** The server found its database damaged: it only restores a backup (architecture §15). */
  | { readonly kind: 'safe-mode' };

export const ACCESS_KEY = ['auth', 'access'] as const;

/**
 * GET /api/v1/auth/session, as where the browser stands. Being signed out or unpaired is an
 * answer, kept as data, and so is a server in safe mode; a lost connection is an error, and the
 * last answer stays meanwhile.
 */
export const accessQuery = queryOptions({
  queryKey: ACCESS_KEY,
  queryFn: async ({ signal }): Promise<Access> => {
    try {
      const session = await call(() => api.GET('/api/v1/auth/session', { signal }));
      return { kind: 'signed-in', session };
    } catch (error) {
      if (isRefusal(error, 'UNAUTHENTICATED')) return { kind: 'signed-out' };
      if (isRefusal(error, 'DEVICE_NOT_PAIRED')) return { kind: 'unpaired' };
      if (isRefusal(error, 'SAFE_MODE')) return { kind: 'safe-mode' };
      throw error;
    }
  },
  // While the server can't be reached, or fails, it is asked again every few seconds.
  refetchInterval: (query) => (isTransient(query.state.error) ? 5_000 : false),
});

/**
 * Sets where the browser stands, from an answer the page got another way: signing in or out, or
 * setting up. A request for it already under way is cancelled first, so that its older answer
 * never lands on top of this one.
 */
export async function setAccess(queryClient: QueryClient, access: Access): Promise<void> {
  await queryClient.cancelQueries({ queryKey: ACCESS_KEY });
  queryClient.setQueryData<Access>(ACCESS_KEY, access);
}

/** POST /api/v1/auth/sign-in: the browser gets the session as a cookie. */
export async function signIn(body: SignInRequest): Promise<Session> {
  const { user, workshop, permissions, expiresAt, passwordChangeRequired } = await call(() =>
    api.POST('/api/v1/auth/sign-in', { body }),
  );
  return { user, workshop, permissions, expiresAt, passwordChangeRequired };
}

/** POST /api/v1/auth/sign-out: ends the session, and the server clears its cookie. */
export function signOut(): Promise<void> {
  return callForNothing(() => api.POST('/api/v1/auth/sign-out'));
}

/**
 * GET /api/v1/auth/session, outside the cache: the session the browser's cookies carry now, or
 * the refusal as a ServerResponseError.
 */
export function currentSession(): Promise<Session> {
  return call(() => api.GET('/api/v1/auth/session'));
}
