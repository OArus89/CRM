// The composition root: `pnpm dev` runs this file directly; the server bundle wraps it (#5).
import { currentHostProfile } from './host/index.ts';
import { startServer } from './server.ts';
import { SERVER_VERSION } from './version.ts';

const server = await startServer({
  profile: currentHostProfile(),
  serverVersion: SERVER_VERSION,
  latestAppVersionCode: null,
  logger: true,
});

const stop = (): void => {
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
