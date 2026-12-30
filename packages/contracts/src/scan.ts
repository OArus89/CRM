import { z } from 'zod';

/**
 * Kinds of scanned code the server tells apart today. The response keeps `kind` a plain string,
 * so a newer server can add kinds without breaking older clients: a client treats an unknown kind
 * like `barcode`.
 */
export const SCANNED_CODE_KINDS = ['workshop_label', 'vin', 'barcode'] as const;

export const scanResolveRequest = z
  .object({
    code: z
      .string()
      .min(1)
      .max(512)
      .describe('The text a scanner read: a workshop label (MS1:<type>:<id>), a VIN or a barcode'),
  })
  .meta({ id: 'ScanResolveRequest' });

export const scanMatch = z
  .object({
    entity: z
      .string()
      .describe('The kind of record, such as work_order, vehicle, product or storage_location'),
    id: z.string().describe('The id of the record'),
    title: z.string().describe('What to show for it: a work order number, a vehicle, a product'),
  })
  .meta({ id: 'ScanMatch' });

export const scanResolveResponse = z
  .object({
    kind: z.string().describe(`What the code looks like, such as ${SCANNED_CODE_KINDS.join(', ')}`),
    matches: z
      .array(scanMatch)
      .describe(
        'The records the code refers to. Empty when there are none, so a client may offer to create one or link the code',
      ),
  })
  .meta({ id: 'ScanResolution' });

export type ScanResolveRequest = z.infer<typeof scanResolveRequest>;
export type ScanResolveResponse = z.infer<typeof scanResolveResponse>;
