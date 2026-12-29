// The composition root: `pnpm dev` runs this file directly, and the server bundle is built from it.
import { currentHostProfile } from './host/index.ts';
import { connectToLauncher } from './launcher-link.ts';
import { startServer } from './server.ts';
import { SERVER_VERSION } from './version.ts';

const server = await startServer({
  profile: currentHostProfile(),
  serverVersion: SERVER_VERSION,
  latestAppVersionCode: null,
  logger: true,
});

let stopping = false;
const stop = (): void => {
  if (stopping) return;
  stopping = true;
  server.close().then(
    () => process.exit(0),
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    },
  );
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
connectToLauncher(SERVER_VERSION, stop);
