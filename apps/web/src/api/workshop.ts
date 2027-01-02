import type { UpdateWorkshopSettingsRequest } from '@motoservice/contracts';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { ACCESS_KEY, type Access } from './auth.ts';
import { api, call } from './client.ts';

/** Every query about the workshop's settings starts with it. */
export const WORKSHOP_KEY = ['workshop'] as const;

/**
 * GET /api/v1/workshop: the workshop's name and print details, with the version a change sends
 * back (docs/modules/work-orders.md, API). Only a user with workshop.edit may read it.
 */
export function workshopSettingsQuery() {
  return queryOptions({
    queryKey: [...WORKSHOP_KEY, 'settings'],
    queryFn: ({ signal }) => call(() => api.GET('/api/v1/workshop', { signal })),
  });
}

/** PATCH /api/v1/workshop, as of the version the form read. */
export function updateWorkshopSettings(body: UpdateWorkshopSettingsRequest) {
  return call(() => api.PATCH('/api/v1/workshop', { body }));
}

/**
 * Gives the session the page runs in the print details PRINT_DETAILS, as the server saved them:
 * its own session has them at once, and the printed documents take them from it
 * (docs/modules/work-orders.md, API). A read of the session already under way is cancelled first,
 * so that an answer from before the save never lands on top.
 */
export async function printDetailsSaved(
  queryClient: QueryClient,
  printDetails: string | null,
): Promise<void> {
  await queryClient.cancelQueries({ queryKey: ACCESS_KEY });
  queryClient.setQueryData<Access>(ACCESS_KEY, (access) => {
    if (access?.kind !== 'signed-in') return access;
    const { session } = access;
    // Only a server older than the print details sends a session without its workshop.
    if (session.workshop === undefined) return access;
    return { ...access, session: { ...session, workshop: { ...session.workshop, printDetails } } };
  });
}
