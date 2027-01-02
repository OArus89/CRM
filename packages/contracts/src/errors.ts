import { z } from 'zod';

/**
 * Error codes the server sends today. The response schema keeps `code` a plain string, so a newer
 * server can add codes without breaking older clients: a client treats an unknown code like
 * `INTERNAL`.
 */
export const ERROR_CODES = [
  'BAD_REQUEST',
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'DEVICE_NOT_PAIRED',
  'INVALID_CREDENTIALS',
  'PASSWORD_CHANGE_REQUIRED',
  'INVALID_PAIRING_CODE',
  'WRONG_DEVICE_KIND',
  'FORBIDDEN',
  'ALREADY_SET_UP',
  'SETUP_IN_PROGRESS',
  'SAFE_MODE',
  'NOT_FOUND',
  'CONFLICT',
  'OWN_DEVICE',
  'RATE_LIMITED',
  'BACKUP_NO_SPACE',
  'BACKUP_CHECK_FAILED',
  'BACKUP_FAILED',
  'BACKUP_DAMAGED',
  'BACKUP_BEFORE_SETUP',
  'BACKUP_TOO_NEW',
  'BACKUP_EXISTS',
  'WRONG_PASSWORD',
  'PASSWORD_CONFIRMATION_REQUIRED',
  'SAME_PASSWORD',
  'SETUP_REQUIRED',
  'LOGIN_TAKEN',
  'LAST_OWNER',
  'OWN_ACCOUNT',
  'PERMISSION_SET_NOT_FOUND',
  'RESTORE_LEAVES_NO_OWNER',
  'POSSIBLE_DUPLICATE',
  'IDEMPOTENCY_KEY_REUSED',
  'CLIENT_NOT_FOUND',
  'CLIENT_ARCHIVED',
  'VEHICLE_ARCHIVED',
  'REASON_REQUIRED',
  'READING_DATE_IN_FUTURE',
  'SERVICE_NAME_TAKEN',
  'SERVICE_ARCHIVED',
  // Work orders (docs/modules/work-orders.md, API).
  'VEHICLE_NOT_FOUND',
  'VEHICLE_NOT_OF_CLIENT',
  'TRANSITION_NOT_ALLOWED',
  'WORK_ORDER_CLOSED',
  'WORK_ORDER_CANCELLED',
  'RESPONSIBLE_REQUIRED',
  'ASSIGNEE_NOT_ALLOWED',
  'PERFORMER_NOT_ASSIGNED',
  'ESTIMATE_EMPTY',
  'ITEM_UNPRICED',
  'TOO_MANY_ITEMS',
  'WORK_ORDER_NOT_FOUND',
  'SERVICE_NOT_FOUND',
  'NOT_IMPLEMENTED',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const errorResponse = z
  .object({
    error: z.object({
      code: z.string().describe(`A machine-readable code, such as ${ERROR_CODES.join(', ')}`),
      message: z
        .string()
        .describe('An English description for developers. Clients never show it as UI text.'),
    }),
  })
  .meta({ id: 'Error' });

export type ErrorResponse = z.infer<typeof errorResponse>;
