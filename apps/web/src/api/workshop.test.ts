import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

// client.ts reads the page's origin as it loads: it is in place before it loads.
vi.hoisted(() => {
  Object.assign(globalThis, { window: { location: { origin: 'https://crm.test' } } });
});

import { ACCESS_KEY, type Access } from './auth.ts';
import { printDetailsSaved } from './workshop.ts';

describe('printDetailsSaved', () => {
  const signedIn: Access = {
    kind: 'signed-in',
    session: {
      user: { id: 'user-1', login: 'owner', displayName: 'Owner' },
      workshop: { name: 'Test workshop', timezone: 'Europe/Moscow', currency: 'RUB' },
      permissions: ['workshop.edit'],
      expiresAt: 1_700_000_000_000,
    },
  };

  /** The print details in the session the page runs in. */
  const sessionDetails = (queryClient: QueryClient) => {
    const access = queryClient.getQueryData<Access>(ACCESS_KEY);
    return access?.kind === 'signed-in' ? access.session.workshop?.printDetails : 'signed out';
  };

  it('gives the session the page runs in the print details the server saved', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<Access>(ACCESS_KEY, signedIn);

    await printDetailsSaved(queryClient, 'Main street 1\nPhone');

    expect(queryClient.getQueryData<Access>(ACCESS_KEY)).toEqual({
      kind: 'signed-in',
      session: {
        ...signedIn.session,
        workshop: {
          name: 'Test workshop',
          timezone: 'Europe/Moscow',
          currency: 'RUB',
          printDetails: 'Main street 1\nPhone',
        },
      },
    });
    await printDetailsSaved(queryClient, null);
    expect(sessionDetails(queryClient)).toBeNull();
  });

  it('cancels a read of the session under way, whose answer may be from before the save', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<Access>(ACCESS_KEY, signedIn);
    // A read of the session that answers, late, as the server had it before the save.
    let answer!: (access: Access) => void;
    const reading = queryClient.fetchQuery({
      queryKey: ACCESS_KEY,
      queryFn: () =>
        new Promise<Access>((resolve) => {
          answer = resolve;
        }),
      staleTime: 0,
    });

    await printDetailsSaved(queryClient, 'Main street 1');
    answer(signedIn);
    await reading.catch(() => undefined);

    expect(sessionDetails(queryClient)).toBe('Main street 1');
  });

  it('leaves a browser that is signed out as it is', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<Access>(ACCESS_KEY, { kind: 'signed-out' });

    await printDetailsSaved(queryClient, 'Main street 1');

    expect(queryClient.getQueryData<Access>(ACCESS_KEY)).toEqual({ kind: 'signed-out' });
  });
});
