import {
  API_VERSION,
  errorResponse,
  MIN_APP_VERSION_CODE,
  metaResponse,
} from '@motoservice/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ApiOptions } from '../../options.ts';

export const metaRoutes: FastifyPluginAsyncZod<ApiOptions> = (app, options) => {
  app.route({
    method: 'GET',
    url: '/meta',
    config: { access: { public: true }, servedInSafeMode: true },
    schema: {
      operationId: 'getMeta',
      summary: 'The server release, the Android app versions it supports, and its CA',
      tags: ['meta'],
      response: { 200: metaResponse, default: errorResponse },
    },
    handler: () => {
      const app = options.latestApp;
      const caFingerprint = options.pairing?.()?.caFingerprint;
      return {
        serverVersion: options.serverVersion,
        apiVersion: API_VERSION,
        minAppVersionCode: MIN_APP_VERSION_CODE,
        latestAppVersionCode: app?.versionCode ?? null,
        ...(app && { latestAppVersionName: app.versionName, latestAppSha256: app.sha256 }),
        ...(caFingerprint !== undefined && { caFingerprint }),
      };
    },
  });
  return Promise.resolve();
};
