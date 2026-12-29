/** What the server sends over IPC once it serves requests (apps/server/src/launcher-link.ts). */
export const READY_MESSAGE_TYPE = 'motoservice:ready';

/** The server exits with this code to be started again, for instance into a staged update. */
export const RESTART_EXIT_CODE = 75;

export function isReadyMessage(message: unknown): boolean {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === READY_MESSAGE_TYPE
  );
}
