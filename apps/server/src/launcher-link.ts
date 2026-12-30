/** The message the launcher waits for (apps/launcher/src/protocol.ts); keep the two in step. */
export const READY_MESSAGE_TYPE = 'motoservice:ready';

/** The exit code that asks the launcher to start the server again, into a staged update if any. */
export const RESTART_EXIT_CODE = 75;

export type LauncherChannel = {
  send?: (message: unknown) => boolean;
  channel?: { unref(): void } | undefined;
  once(event: 'disconnect', listener: () => void): unknown;
};

/**
 * When the launcher started this process (architecture §6), tells it the server is ready, and
 * stops the server if the launcher goes away. Without a launcher, as under `pnpm dev`, it does
 * nothing.
 */
export function connectToLauncher(
  version: string,
  stop: () => void,
  ipc: LauncherChannel = process,
): void {
  if (ipc.send === undefined) return;
  ipc.send({ type: READY_MESSAGE_TYPE, version });
  // The channel alone must not keep the process alive.
  ipc.channel?.unref();
  ipc.once('disconnect', stop);
}
