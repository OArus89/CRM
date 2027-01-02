import { errorResponse, scanResolveRequest, scanResolveResponse } from '@motoservice/contracts';
import { classifyScannedCode } from '@motoservice/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ApiContext } from '../../options.ts';
import { callerOf } from '../../platform/access.ts';
import { scannedVehicles } from '../vehicles/vehicles.ts';
import { scannedWorkOrders } from '../work-orders/list.ts';

/**
 * What a scanned code refers to (architecture §11, §14): a workshop label names one record, and
 * any other code may be a vehicle's VIN or frame number. Each kind of record is matched only for a
 * caller who may read it: vehicles for vehicles.read (docs/modules/vehicles.md), and work orders
 * for work_orders.read, within the caller's scope (docs/modules/work-orders.md).
 */
export const scanRoutes: FastifyPluginAsyncZod<ApiContext> = (app, { db }) => {
  app.route({
    method: 'POST',
    url: '/scan/resolve',
    config: { access: { requires: ['scan.resolve'] } },
    schema: {
      operationId: 'resolveScan',
      summary: 'What a scanned code refers to: a workshop label, a VIN or a barcode',
      description:
        "A workshop label names one record, a VIN may match vehicles, and a barcode may match products (architecture §11). A vehicle label, or a VIN or barcode equal to an active vehicle's VIN, resolves to that vehicle for a caller with vehicles.read; products follow in R2.",
      tags: ['scan'],
      body: scanResolveRequest,
      response: { 200: scanResolveResponse, default: errorResponse },
    },
    handler: (request) => {
      const caller = callerOf(request);
      const scanned = classifyScannedCode(request.body.code);
      return {
        kind: scanned.kind,
        matches: [
          ...(caller.permissions.has('vehicles.read')
            ? scannedVehicles(db, caller.workshopId, scanned)
            : []),
          ...(caller.permissions.has('work_orders.read')
            ? scannedWorkOrders(db, caller, scanned)
            : []),
        ],
      };
    },
  });
  return Promise.resolve();
};
