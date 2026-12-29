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
    config: { access: { public: true } },
    schema: {
      operationId: 'getMeta',
      summary: 'The server release and the Android app versions it supports',
      tags: ['meta'],
      response: { 200: metaResponse, default: errorResponse },
    },
    handler: () => ({
      serverVersion: options.serverVersion,
      apiVersion: API_VERSION,
      minAppVersionCode: MIN_APP_VERSION_CODE,
      latestAppVersionCode: options.latestAppVersionCode,
    }),
  });
  return Promise.resolve();
};
