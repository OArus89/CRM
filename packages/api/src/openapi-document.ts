import Fastify from 'fastify';
import { registerApi } from './app.ts';
import { openApiJson } from './platform/openapi.ts';

/** The committed `packages/contracts/openapi.json`, built from the real route registrations. */
export async function generateOpenApiJson(): Promise<string> {
  const app = Fastify();
  try {
    await registerApi(app, { serverVersion: '0.0.0-dev', latestAppVersionCode: null });
    await app.ready();
    return openApiJson(app);
  } finally {
    await app.close();
  }
}
