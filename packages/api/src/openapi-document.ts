import { closeDatabase, openDatabase } from '@motoservice/db';
import Fastify from 'fastify';
import { registerApi } from './app.ts';
import { openApiJson } from './platform/openapi.ts';

/** The committed `packages/contracts/openapi.json`, built from the real route registrations. */
export async function generateOpenApiJson(): Promise<string> {
  const app = Fastify();
  // Registering the routes reads nothing, so an empty database will do.
  const database = openDatabase(':memory:');
  try {
    await registerApi(app, { serverVersion: '0.0.0-dev', latestApp: null, database });
    await app.ready();
    return openApiJson(app);
  } finally {
    await app.close();
    closeDatabase(database);
  }
}
