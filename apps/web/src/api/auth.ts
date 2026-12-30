import type { Session, SignInRequest } from '@motoservice/contracts';
import { queryOptions } from '@tanstack/react-query';
import { api, call, callForNothing, isRefusal, ServerUnreachableError } from './client.ts';

/** Where this browser stands with the server, which decides what the gate shows. */
export type Access =
  | { readonly kind: 'signed-in'; readonly session: Session }
  | { readonly kind: 'signed-out' }
  | { readonly kind: 'unpaired' };

export const ACCESS_KEY = ['auth', 'access'] as const;

/**
 * GET /api/v1/auth/session, as where the browser stands. Being signed out or unpaired is an
 * answer, kept as data; a lost connection is an error, and the last answer stays meanwhile.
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
      throw error;
    }
  },
  // While the server can't be reached, it is asked again every few seconds.
  refetchInterval: (query) => (query.state.error instanceof ServerUnreachableError ? 5_000 : false),
});

/** POST /api/v1/auth/sign-in: the browser gets the session as a cookie. */
export async function signIn(body: SignInRequest): Promise<Session> {
  const { user, permissions, expiresAt } = await call(() =>
    api.POST('/api/v1/auth/sign-in', { body }),
  );
  return { user, permissions, expiresAt };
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
