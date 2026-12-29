import Fastify, { type FastifyInstance } from 'fastify';
import { registerApi } from './app.ts';
import type { RouteRecord } from './platform/access.ts';

export const TEST_SERVER_VERSION = '1.4.0-canary.7';

/** A ready API instance for `inject()` tests, with the routes it registered. */
export async function buildTestApi(): Promise<{
  app: FastifyInstance;
  routes: readonly RouteRecord[];
}> {
  const app = Fastify();
  const routes = await registerApi(app, {
    serverVersion: TEST_SERVER_VERSION,
    latestAppVersionCode: 10_400_007,
  });
  await app.ready();
  return { app, routes };
}
