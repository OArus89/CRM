import { errorResponse, scanResolveRequest, scanResolveResponse } from '@motoservice/contracts';
import { classifyScannedCode } from '@motoservice/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

export const scanRoutes: FastifyPluginAsyncZod = (app) => {
  app.route({
    method: 'POST',
    url: '/scan/resolve',
    config: { access: { requires: ['scan.resolve'] } },
    schema: {
      operationId: 'resolveScan',
      summary: 'What a scanned code refers to: a workshop label, a VIN or a barcode',
      description:
        'A workshop label names one record, a VIN may match vehicles, and a barcode may match products (architecture §11). Until those records exist, every code resolves to no matches.',
      tags: ['scan'],
      body: scanResolveRequest,
      response: { 200: scanResolveResponse, default: errorResponse },
    },
    handler: (request) => ({
      kind: classifyScannedCode(request.body.code).kind,
      matches: [],
    }),
  });
  return Promise.resolve();
};
