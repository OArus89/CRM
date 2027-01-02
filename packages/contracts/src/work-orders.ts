import {
  APPROVAL_COMMENT_MAX_LENGTH,
  APPROVAL_METHODS,
  DISCOUNT_BP_MAX,
  ESTIMATE_DECISIONS,
  ITEM_COMMENT_MAX_LENGTH,
  ITEM_NAME_MAX_LENGTH,
  ITEM_PRICE_MAX,
  ITEM_QUANTITY_MAX,
  ITEM_QUANTITY_MIN,
  ITEM_UNITS,
  OPEN_WORK_ORDER_STATUSES,
  READING_REASON_MAX_LENGTH,
  READING_VALUE_MAX,
  WORK_ORDER_COMMENT_MAX_LENGTH,
  WORK_ORDER_COMPLAINT_MAX_LENGTH,
  WORK_ORDER_CONDITION_MAX_LENGTH,
  WORK_ORDER_DIAGNOSTICS_MAX_LENGTH,
  WORK_ORDER_ITEM_KINDS,
  WORK_ORDER_PERFORMERS_MAX,
  WORK_ORDER_QUERY_MAX_LENGTH,
  WORK_ORDER_REASON_MAX_LENGTH,
  WORK_ORDER_RECOMMENDATIONS_MAX_LENGTH,
  WORK_ORDER_RESULT_MAX_LENGTH,
  WORK_ORDER_STATUSES,
  WORK_ORDER_TYPES,
} from '@motoservice/domain';
import { z } from 'zod';
import { nextCursor, pageQuery } from './common.ts';
import { vehicleReading } from './vehicles.ts';

// The schemas of work orders (docs/modules/work-orders.md, API). Money crosses the API in minor
// units of the order's currency, quantities in thousandths and discounts in basis points, all as
// integers. No request carries an amount or a total: the server computes them (WO-010).

const ID = z.string().min(1).max(64);

const CLEARS = 'An empty string or null clears it. In an edit, leave it out to keep it as it is.';

const version = z
  .number()
  .int()
  .describe(
    'The version of the order as the client read it: an older one gets CONFLICT, and changes nothing',
  );

/** A text field of an order, at most MAX characters once trimmed. */
const orderText = (max: number, what: string) =>
  z.string().trim().max(max).nullable().optional().describe(`${what} ${CLEARS}`);

/** The fields an order is created with, and an edit may change (WO-004, WO-005). */
const orderFields = {
  type: z
    .enum(WORK_ORDER_TYPES)
    .describe('The type of work (spec §9.4). A later release may add types'),
  complaint: orderText(
    WORK_ORDER_COMPLAINT_MAX_LENGTH,
    "The client's complaint, the result wanted or the task, as the type labels it.",
  ),
  condition: orderText(
    WORK_ORDER_CONDITION_MAX_LENGTH,
    'The condition at intake, such as damage and completeness. Fixed once the order is accepted: a change then gets VALIDATION_FAILED.',
  ),
  dueOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional()
    .describe(
      'The planned due date, YYYY-MM-DD, a day of the calendar. Null clears it; in an edit, leave it out to keep it.',
    ),
};

export const workOrderIntakeReading = z
  .object({
    value: z
      .number()
      .int()
      .min(0)
      .max(READING_VALUE_MAX)
      .describe(
        "Mileage in whole units of the vehicle's mileage unit; engine hours in tenths of an hour",
      ),
    reason: z
      .string()
      .trim()
      .max(READING_REASON_MAX_LENGTH)
      .optional()
      .describe(
        'Why the reading is lower than the one before it: needed then, with readings.lower. A blank one is none: REASON_REQUIRED',
      ),
  })
  .meta({ id: 'WorkOrderIntakeReading' });

export const workOrderIntakeReadings = z
  .object({
    mileage: workOrderIntakeReading.optional(),
    engineHours: workOrderIntakeReading.optional(),
  })
  .meta({ id: 'WorkOrderIntakeReadings' });

export const createWorkOrderRequest = z
  .object({
    status: z
      .enum(['accepted', 'draft'])
      .describe(
        'accepted when the vehicle is here: the intake, which sets acceptedAt. draft to finish later, which takes no readings',
      ),
    clientId: ID.describe('The active client the order is for'),
    vehicleId: ID.describe(
      "An active vehicle of that client: another client's is VEHICLE_NOT_OF_CLIENT",
    ),
    ...orderFields,
    responsibleId: ID.nullable()
      .optional()
      .describe(
        'The responsible person, one of GET /work-orders/assignees. Naming any assignee needs work_orders.assign',
      ),
    performerIds: z
      .array(ID)
      .max(WORK_ORDER_PERFORMERS_MAX)
      .optional()
      .describe(
        `The performers, at most ${WORK_ORDER_PERFORMERS_MAX}, each one of GET /work-orders/assignees`,
      ),
    readings: workOrderIntakeReadings
      .optional()
      .describe(
        "Readings at intake (spec §5 A), dated today in the workshop's time zone, with the order as their source: they need readings.create. A draft with a reading gets VALIDATION_FAILED",
      ),
  })
  // WO-002: a draft takes no readings, since the vehicle isn't there.
  .refine(
    (request) =>
      request.status === 'accepted' ||
      (request.readings?.mileage === undefined && request.readings?.engineHours === undefined),
    { path: ['readings'], message: 'A draft takes no readings: the vehicle is not here yet' },
  )
  .meta({ id: 'CreateWorkOrderRequest' });

export const updateWorkOrderRequest = z
  .object({
    version,
    type: orderFields.type.optional(),
    complaint: orderFields.complaint,
    condition: orderFields.condition,
    diagnostics: orderText(WORK_ORDER_DIAGNOSTICS_MAX_LENGTH, 'What the diagnostics found.'),
    result: orderText(WORK_ORDER_RESULT_MAX_LENGTH, 'What was done.'),
    recommendations: orderText(
      WORK_ORDER_RECOMMENDATIONS_MAX_LENGTH,
      'Recommendations and the next service, such as work the client declined.',
    ),
    dueOn: orderFields.dueOn,
  })
  .meta({ id: 'UpdateWorkOrderRequest' });

const PRICE = `The price of one unit, in minor units of the order's currency: from 0 to ${ITEM_PRICE_MAX}. Setting or changing one needs work_orders.prices (FORBIDDEN), but for a price-list line at its list price, or a price sent unchanged. A price once set is changed, never cleared`;

/** The fields of a line (WO-006). */
const lineFields = {
  price: z.number().int().min(0).max(ITEM_PRICE_MAX).describe(PRICE),
  quantity: z
    .number()
    .int()
    .min(ITEM_QUANTITY_MIN)
    .max(ITEM_QUANTITY_MAX)
    .describe('In thousandths of the unit: 1.5 h is 1500, from 0.001 to 1,000 units'),
  discountBp: z
    .number()
    .int()
    .min(0)
    .max(DISCOUNT_BP_MAX)
    .describe('The discount in basis points: 7.5% is 750, up to 100%. It needs work_orders.prices'),
  comment: z
    .string()
    .trim()
    .max(ITEM_COMMENT_MAX_LENGTH)
    .nullable()
    .optional()
    .describe(`Such as the wheel and the tire size. ${CLEARS}`),
  performerId: ID.nullable()
    .optional()
    .describe(
      "Who does the work of a labor line: one of the order's assignees, or PERFORMER_NOT_ASSIGNED. A material line has none. Null clears it",
    ),
  name: z
    .string()
    .trim()
    .min(1)
    .max(ITEM_NAME_MAX_LENGTH)
    .describe("The name of a free-text or material line. A price-list line copies its service's"),
  unit: z
    .enum(ITEM_UNITS)
    .describe(
      "The unit of a free-text or material line. A price-list line copies its service's. A later release may add units",
    ),
};

export const addWorkOrderItemRequest = z
  .object({
    version,
    kind: z
      .enum(WORK_ORDER_ITEM_KINDS)
      .describe('labor, from the price list or typed; or material: a part, material or consumable'),
    serviceId: ID.optional().describe(
      'The active service a labor line comes from, whose name, unit and price it copies. Leave it out for a line typed by hand',
    ),
    name: lineFields.name.optional(),
    unit: lineFields.unit.optional(),
    price: lineFields.price
      .optional()
      .describe(
        `${PRICE}. Left out, a price-list line takes the list price, unless that is 0, and a line typed by hand has no price`,
      ),
    quantity: lineFields.quantity,
    discountBp: lineFields.discountBp.optional(),
    comment: lineFields.comment,
    performerId: lineFields.performerId,
  })
  // WO-006: only labor comes from the price list, and only labor has a performer; a price-list
  // line copies its name and unit, and any other line needs both.
  .superRefine((line, context) => {
    const refuse = (field: string, message: string) =>
      context.addIssue({ code: 'custom', path: [field], message });
    if (line.kind === 'material' && line.serviceId !== undefined)
      refuse('serviceId', 'A material line comes from no service');
    if (line.kind === 'material' && line.performerId != null)
      refuse('performerId', 'A material line has no performer');
    if (line.serviceId === undefined) {
      if (line.name === undefined) refuse('name', 'A line without a service needs a name');
      if (line.unit === undefined) refuse('unit', 'A line without a service needs a unit');
    } else {
      if (line.name !== undefined) refuse('name', 'A price-list line copies its name');
      if (line.unit !== undefined) refuse('unit', 'A price-list line copies its unit');
    }
  })
  .meta({ id: 'AddWorkOrderItemRequest' });

export const updateWorkOrderItemRequest = z
  .object({
    version,
    quantity: lineFields.quantity.optional(),
    price: lineFields.price.optional(),
    discountBp: lineFields.discountBp.optional(),
    comment: lineFields.comment,
    performerId: lineFields.performerId,
    name: lineFields.name
      .optional()
      .describe('A new name for a free-text or material line: a price-list line keeps its own'),
    unit: lineFields.unit
      .optional()
      .describe('A new unit for a free-text or material line: a price-list line keeps its own'),
  })
  .meta({ id: 'UpdateWorkOrderItemRequest' });

export const removeWorkOrderItemQuery = z.object({
  version: z.coerce
    .number()
    .int()
    .describe(
      'The version of the order as the client read it: an older one gets CONFLICT, and removes nothing',
    ),
});

export const setWorkOrderAssignmentsRequest = z
  .object({
    version,
    responsibleId: ID.nullable().describe(
      'The responsible person, whom closing needs; null for none',
    ),
    performerIds: z
      .array(ID)
      .max(WORK_ORDER_PERFORMERS_MAX)
      .describe(
        `The performers, at most ${WORK_ORDER_PERFORMERS_MAX}, in any order; a duplicate counts once. One user can be the responsible person and a performer`,
      ),
  })
  .meta({ id: 'SetWorkOrderAssignmentsRequest' });

export const changeWorkOrderStatusRequest = z
  .object({
    version,
    status: z
      .enum(OPEN_WORK_ORDER_STATUSES)
      .describe(
        "The status to move the order to, one of the card's nextStatuses. closed and cancelled have routes of their own: VALIDATION_FAILED here",
      ),
    comment: z
      .string()
      .trim()
      .max(WORK_ORDER_REASON_MAX_LENGTH)
      .optional()
      .describe('The reason, which on_hold needs: a blank one is none, REASON_REQUIRED'),
  })
  .meta({ id: 'ChangeWorkOrderStatusRequest' });

export const cancelWorkOrderRequest = z
  .object({
    version,
    reason: z
      .string()
      .trim()
      .max(WORK_ORDER_REASON_MAX_LENGTH)
      .optional()
      .describe(
        'Why the order is cancelled, which cancelling needs: a blank one is none, REASON_REQUIRED',
      ),
  })
  .meta({ id: 'CancelWorkOrderRequest' });

export const recordWorkOrderApprovalRequest = z
  .object({
    version,
    decision: z.enum(ESTIMATE_DECISIONS).describe("The client's decision on the estimate"),
    method: z
      .enum(APPROVAL_METHODS)
      .describe('How the client decided: in person, by phone or in a messenger'),
    comment: z
      .string()
      .trim()
      .max(APPROVAL_COMMENT_MAX_LENGTH)
      .nullable()
      .optional()
      .describe('Such as who agreed by phone'),
  })
  .meta({ id: 'RecordWorkOrderApprovalRequest' });

export const addWorkOrderCommentRequest = z
  .object({
    text: z.string().trim().min(1).max(WORK_ORDER_COMMENT_MAX_LENGTH),
  })
  .meta({ id: 'AddWorkOrderCommentRequest' });

// The answers. Codes the server sends, such as a status or a unit, are plain strings, so that a
// newer server can add one: a client shows one it doesn't know as other.

export const workOrderStatusChange = z
  .object({
    id: z.string(),
    oldStatus: z.string().nullable().describe('Null for the status the order was created with'),
    newStatus: z.string(),
    comment: z.string().nullable().describe('The reason, which on_hold and cancelled always have'),
    authorId: z.string(),
    authorName: z.string().describe("The author's display name"),
    createdAt: z.number().int().describe('When it changed, in epoch milliseconds'),
  })
  .meta({ id: 'WorkOrderStatusChange' });

export const workOrderClient = z
  .object({
    id: z.string(),
    name: z.string(),
    phone: z.string().nullable().describe('The main phone; null when the client has none'),
    archived: z.boolean().describe('Whether the client is in the archive'),
  })
  .meta({ id: 'WorkOrderClient' });

export const workOrderVehicle = z
  .object({
    id: z.string(),
    make: z.string().nullable(),
    model: z.string().nullable(),
    year: z.number().int().nullable(),
    vin: z.string().nullable(),
    registration: z.string().nullable(),
    mileageUnit: z.string().describe('km or mi: the unit a new mileage reading takes'),
    archived: z.boolean().describe('Whether the vehicle is in the archive'),
    lastMileage: vehicleReading
      .nullable()
      .describe("The vehicle's newest mileage reading in its unit; null when there is none"),
    lastEngineHours: vehicleReading
      .nullable()
      .describe("The vehicle's newest engine-hours reading; null when there is none"),
  })
  .meta({ id: 'WorkOrderVehicle' });

export const workOrderItem = z
  .object({
    id: z.string(),
    kind: z
      .string()
      .describe(
        `Such as ${WORK_ORDER_ITEM_KINDS.join(' or ')}. A client lists a kind it doesn't know with the materials`,
      ),
    serviceId: z
      .string()
      .nullable()
      .describe('The service a labor line came from; null for a line typed by hand'),
    name: z.string().describe('As it was when the line was made, or as typed'),
    unit: z
      .string()
      .describe(
        `Such as ${ITEM_UNITS.join(', ')}. A client shows a unit it doesn't know as a unit in general`,
      ),
    quantity: z.number().int().describe('In thousandths of the unit'),
    price: z
      .number()
      .int()
      .nullable()
      .describe('The price of one unit, in minor units; null while the line has no price'),
    discountBp: z.number().int().describe('The discount in basis points'),
    undiscountedAmount: z
      .number()
      .int()
      .nullable()
      .describe('Price × quantity, rounded half up to the minor unit; null without a price'),
    discountAmount: z
      .number()
      .int()
      .nullable()
      .describe('The undiscounted amount less the amount; null without a price'),
    amount: z
      .number()
      .int()
      .nullable()
      .describe(
        'What the line adds to the total: price × quantity less the discount, rounded once, half up, to the minor unit; null without a price',
      ),
    comment: z.string().nullable(),
    performerId: z.string().nullable(),
    performerName: z.string().nullable().describe("The performer's display name"),
    approved: z
      .boolean()
      .nullable()
      .describe(
        'Whether the newest approved estimate holds the line at this amount; null before any approval',
      ),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
  .meta({ id: 'WorkOrderItem' });

export const workOrderAssignee = z
  .object({
    id: z.string(),
    name: z.string().describe('The display name'),
    active: z
      .boolean()
      .describe('False once the account is deactivated: their open orders need someone else'),
  })
  .meta({ id: 'WorkOrderAssignee' });

/** A decision on an estimate, as the card and the list of versions show it. */
const decisionFields = {
  id: z.string(),
  estimateVersion: z.number().int().describe('1, 2, … per order'),
  decision: z.string().describe(`Such as ${ESTIMATE_DECISIONS.join(' or ')}`),
  method: z.string().describe(`Such as ${APPROVAL_METHODS.join(', ')}`),
  amount: z
    .number()
    .int()
    .describe('The estimate: the total put to the client, in minor units of the currency'),
  comment: z.string().nullable(),
  recordedById: z.string(),
  recordedByName: z.string(),
  createdAt: z.number().int().describe('When the decision was recorded, in epoch milliseconds'),
};

export const workOrderDecision = z.object(decisionFields).meta({ id: 'WorkOrderDecision' });

export const workOrderApprovalItem = z
  .object({
    id: z.string().describe("The line's id"),
    kind: z.string(),
    name: z.string(),
    unit: z.string(),
    quantity: z.number().int(),
    price: z.number().int(),
    discountBp: z.number().int(),
    amount: z.number().int(),
  })
  .meta({ id: 'WorkOrderApprovalItem' });

export const workOrderApproval = z
  .object({
    ...decisionFields,
    items: z.array(workOrderApprovalItem).describe('The lines put to the client, as they were'),
  })
  .meta({ id: 'WorkOrderApproval' });

const statusFields = {
  status: z
    .string()
    .describe(
      `Such as ${WORK_ORDER_STATUSES.join(', ')}. A client shows a status it doesn't know as another status`,
    ),
  heldFrom: z
    .string()
    .nullable()
    .describe('The status an order on hold resumes to; null unless on hold'),
};

const overdue = z
  .boolean()
  .describe(
    "Whether the due date has passed in the workshop's time zone, for an open order neither ready nor on hold from ready",
  );

export const workOrder = z
  .object({
    id: z.string(),
    number: z.number().int().describe('The number people use, per workshop'),
    type: z
      .string()
      .describe(
        `Such as ${WORK_ORDER_TYPES.join(', ')}. A client shows a type it doesn't know as other`,
      ),
    ...statusFields,
    lastStatusChange: workOrderStatusChange.describe(
      'The newest status change: when, by whom, and its reason',
    ),
    client: workOrderClient
      .nullable()
      .describe(
        "The order's client; null on an order the caller sees only as the vehicle's history, whose client may be a previous owner",
      ),
    vehicle: workOrderVehicle,
    readings: z.array(vehicleReading).describe('The readings entered with the order, newest first'),
    complaint: z.string().nullable(),
    condition: z.string().nullable(),
    diagnostics: z.string().nullable(),
    result: z.string().nullable(),
    recommendations: z.string().nullable(),
    dueOn: z.string().nullable().describe('The planned due date, YYYY-MM-DD'),
    overdue,
    items: z.array(workOrderItem).describe('The lines, in the order they were added'),
    undiscountedTotal: z
      .number()
      .int()
      .describe("The sum of the priced lines' undiscounted amounts"),
    discountTotal: z.number().int().describe("The sum of the priced lines' discounts"),
    total: z
      .number()
      .int()
      .describe(
        "The actual total: the sum of the priced lines' amounts, in minor units of currency. Frozen at closing",
      ),
    unpricedCount: z
      .number()
      .int()
      .describe('How many lines have no price: recording an estimate and closing need none'),
    currency: z.string().describe('The ISO 4217 code of every amount of the order'),
    approvedEstimate: workOrderDecision
      .nullable()
      .describe('The newest approved estimate; null when none was approved'),
    lastDecision: workOrderDecision
      .nullable()
      .describe('The newest decision, approved or declined; null before any'),
    responsible: workOrderAssignee.nullable().describe('Null until one is assigned'),
    performers: z.array(workOrderAssignee),
    nextStatuses: z
      .array(z.string())
      .describe(
        'The statuses this caller may move the order to now, closed and cancelled included: one button each',
      ),
    acceptedAt: z
      .number()
      .int()
      .nullable()
      .describe('The intake, in epoch milliseconds; null for a draft'),
    closedAt: z.number().int().nullable(),
    cancelledAt: z.number().int().nullable(),
    createdById: z.string(),
    createdByName: z.string(),
    version: z.number().int().describe('The version to send back with a change'),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
  .meta({ id: 'WorkOrder' });

export const workOrderListClient = z
  .object({ id: z.string(), name: z.string() })
  .meta({ id: 'WorkOrderListClient' });

export const workOrderListVehicle = z
  .object({
    id: z.string(),
    title: z.string().describe('The make, model and year'),
    registration: z.string().nullable(),
  })
  .meta({ id: 'WorkOrderListVehicle' });

export const workOrderListItem = z
  .object({
    id: z.string(),
    number: z.number().int(),
    type: z.string(),
    ...statusFields,
    client: workOrderListClient
      .nullable()
      .describe("Null on an order the caller sees only as the vehicle's history"),
    vehicle: workOrderListVehicle,
    responsible: workOrderAssignee.nullable(),
    dueOn: z.string().nullable(),
    overdue,
    acceptedAt: z.number().int().nullable(),
    closedAt: z.number().int().nullable(),
    total: z.number().int(),
    currency: z.string(),
    mileage: vehicleReading
      .nullable()
      .describe('The newest mileage reading entered with the order, with its unit'),
    engineHours: vehicleReading
      .nullable()
      .describe('The newest engine-hours reading entered with the order'),
  })
  .meta({ id: 'WorkOrderListItem' });

export const workOrderPage = z
  .object({
    items: z.array(workOrderListItem).describe('The orders of this page, newest first, by number'),
    nextCursor,
  })
  .meta({ id: 'WorkOrderPage' });

/** A pattern for one of WORDS, or for codes of VALUES, comma-separated. */
const codeList = (values: readonly string[], words: readonly string[]) =>
  new RegExp(`^(${[...words, `(${values.join('|')})(,(${values.join('|')}))*`].join('|')})$`);

export const workOrderListQuery = z.object({
  query: z
    .string()
    .max(WORK_ORDER_QUERY_MAX_LENGTH)
    .optional()
    .describe(
      "Finds orders by their number, with an optional No. sign or #; by their client's name or phone; or by their vehicle's VIN, registration, make or model",
    ),
  status: z
    .string()
    .regex(codeList(WORK_ORDER_STATUSES, ['open', 'active', 'all']))
    .optional()
    .describe(
      'Status codes, comma-separated; or open, the default, for every status but closed and cancelled; active, for the open ones but draft; or all',
    ),
  type: z
    .string()
    .regex(codeList(WORK_ORDER_TYPES, []))
    .optional()
    .describe('Type codes, comma-separated; every type when left out'),
  assigneeId: ID.optional().describe(
    "Lists only the orders this user is assigned to, as responsible person or performer; me for the caller's own",
  ),
  clientId: ID.optional().describe("Lists only this client's orders"),
  vehicleId: ID.optional().describe("Lists only this vehicle's orders"),
  ...pageQuery,
});

export const assignableUser = z
  .object({ id: z.string(), name: z.string().describe('The display name') })
  .meta({ id: 'AssignableUser' });

export const assignableUsers = z
  .object({
    users: z
      .array(assignableUser)
      .describe('The active users who see work orders, in name order: whom an order can be given'),
  })
  .meta({ id: 'AssignableUsers' });

export const workOrderStatusPage = z
  .object({
    items: z.array(workOrderStatusChange).describe('Newest first'),
    nextCursor,
  })
  .meta({ id: 'WorkOrderStatusPage' });

export const workOrderApprovalPage = z
  .object({
    items: z.array(workOrderApproval).describe('The estimate versions, newest first'),
    nextCursor,
  })
  .meta({ id: 'WorkOrderApprovalPage' });

export const workOrderComment = z
  .object({
    id: z.string(),
    text: z.string(),
    authorId: z.string(),
    authorName: z.string(),
    createdAt: z.number().int(),
  })
  .meta({ id: 'WorkOrderComment' });

export const workOrderCommentPage = z
  .object({
    items: z.array(workOrderComment).describe('Newest first'),
    nextCursor,
  })
  .meta({ id: 'WorkOrderCommentPage' });

export const workOrderChangeField = z
  .object({
    field: z.string().describe('Such as status, total or item.price'),
    before: z
      .string()
      .nullable()
      .describe(
        'The value before, as JSON text, such as "in_progress" or 150000. Before and after both null: the field changed, and its values, which can hold personal data, are not kept',
      ),
    after: z.string().nullable().describe('The value after, as JSON text'),
  })
  .meta({ id: 'WorkOrderChangeField' });

export const workOrderChange = z
  .object({
    id: z.string(),
    action: z.string().describe('Such as work_order.status_changed'),
    at: z.number().int().describe('When, in epoch milliseconds'),
    authorId: z.string().nullable().describe("Null for the server's own work"),
    authorName: z.string().nullable(),
    fields: z.array(workOrderChangeField),
  })
  .meta({ id: 'WorkOrderChange' });

export const workOrderChangePage = z
  .object({
    items: z.array(workOrderChange).describe('Newest first'),
    nextCursor,
  })
  .meta({ id: 'WorkOrderChangePage' });

export const workOrderParams = z.object({ workOrderId: ID });

export const workOrderItemParams = z.object({ workOrderId: ID, itemId: ID });

export const workOrderHistoryQuery = z.object({ ...pageQuery });

export type WorkOrderIntakeReading = z.infer<typeof workOrderIntakeReading>;
export type WorkOrderIntakeReadings = z.infer<typeof workOrderIntakeReadings>;
export type CreateWorkOrderRequest = z.infer<typeof createWorkOrderRequest>;
export type UpdateWorkOrderRequest = z.infer<typeof updateWorkOrderRequest>;
export type AddWorkOrderItemRequest = z.infer<typeof addWorkOrderItemRequest>;
export type UpdateWorkOrderItemRequest = z.infer<typeof updateWorkOrderItemRequest>;
export type RemoveWorkOrderItemQuery = z.infer<typeof removeWorkOrderItemQuery>;
export type SetWorkOrderAssignmentsRequest = z.infer<typeof setWorkOrderAssignmentsRequest>;
export type ChangeWorkOrderStatusRequest = z.infer<typeof changeWorkOrderStatusRequest>;
export type CancelWorkOrderRequest = z.infer<typeof cancelWorkOrderRequest>;
export type RecordWorkOrderApprovalRequest = z.infer<typeof recordWorkOrderApprovalRequest>;
export type AddWorkOrderCommentRequest = z.infer<typeof addWorkOrderCommentRequest>;
export type WorkOrderStatusChange = z.infer<typeof workOrderStatusChange>;
export type WorkOrderClient = z.infer<typeof workOrderClient>;
export type WorkOrderVehicle = z.infer<typeof workOrderVehicle>;
export type WorkOrderItem = z.infer<typeof workOrderItem>;
export type WorkOrderAssignee = z.infer<typeof workOrderAssignee>;
export type WorkOrderDecision = z.infer<typeof workOrderDecision>;
export type WorkOrderApprovalItem = z.infer<typeof workOrderApprovalItem>;
export type WorkOrderApproval = z.infer<typeof workOrderApproval>;
export type WorkOrder = z.infer<typeof workOrder>;
export type WorkOrderListClient = z.infer<typeof workOrderListClient>;
export type WorkOrderListVehicle = z.infer<typeof workOrderListVehicle>;
export type WorkOrderListItem = z.infer<typeof workOrderListItem>;
export type WorkOrderPage = z.infer<typeof workOrderPage>;
export type WorkOrderListQuery = z.infer<typeof workOrderListQuery>;
export type AssignableUser = z.infer<typeof assignableUser>;
export type AssignableUsers = z.infer<typeof assignableUsers>;
export type WorkOrderStatusPage = z.infer<typeof workOrderStatusPage>;
export type WorkOrderApprovalPage = z.infer<typeof workOrderApprovalPage>;
export type WorkOrderComment = z.infer<typeof workOrderComment>;
export type WorkOrderCommentPage = z.infer<typeof workOrderCommentPage>;
export type WorkOrderChangeField = z.infer<typeof workOrderChangeField>;
export type WorkOrderChange = z.infer<typeof workOrderChange>;
export type WorkOrderChangePage = z.infer<typeof workOrderChangePage>;
