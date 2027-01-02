import {
  addWorkOrderCommentRequest,
  addWorkOrderItemRequest,
  assignableUsers,
  cancelWorkOrderRequest,
  changeWorkOrderStatusRequest,
  createWorkOrderRequest,
  errorResponse,
  IDEMPOTENCY_KEY_HEADER,
  idempotencyHeaders,
  recordWorkOrderApprovalRequest,
  removeWorkOrderItemQuery,
  setWorkOrderAssignmentsRequest,
  updateWorkOrderItemRequest,
  updateWorkOrderRequest,
  versionRequest,
  workOrder,
  workOrderApprovalPage,
  workOrderChangePage,
  workOrderComment,
  workOrderCommentPage,
  workOrderHistoryQuery,
  workOrderItemParams,
  workOrderListQuery,
  workOrderPage,
  workOrderParams,
  workOrderStatusPage,
} from '@motoservice/contracts';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { ApiContext } from '../../options.ts';
import { callerOf } from '../../platform/access.ts';
import { ApiError } from '../../platform/errors.ts';
import { assigneesOf, setAssignments } from './assignments.ts';
import { cardOf } from './card.ts';
import { updateWorkOrder } from './edits.ts';
import { createWorkOrder } from './intake.ts';
import { listWorkOrders } from './list.ts';
import { outcomeOf, type Outcome, type Refusal } from './orders.ts';

/** What a route answers until the issue that implements its use case lands. */
function notYet(issue: number): () => never {
  return () => {
    throw new ApiError('NOT_IMPLEMENTED', 501, `Not implemented yet (#${issue})`);
  };
}

/** Statuses, cancelling and the status history. */
const STATUSES = 160;
/** Lines, money, estimates and closing. */
const LINES = 161;
/** Comments and the change log. */
const COMMENTS = 162;

const CARD = 'Answers with the card, as GET does: its version, its sums and nextStatuses.';
const OPEN_ONLY =
  'A closed or cancelled order is WORK_ORDER_CLOSED or WORK_ORDER_CANCELLED, and an order the caller does not see is NOT_FOUND.';

/** The error a refusal of a use case answers. */
function refusalError(refusal: Refusal): ApiError {
  switch (refusal.kind) {
    case 'not-found':
      return new ApiError('NOT_FOUND', 404, 'No such work order');
    case 'closed':
      return new ApiError(
        'WORK_ORDER_CLOSED',
        422,
        'The order is closed: nothing of it changes again but its comments',
      );
    case 'cancelled':
      return new ApiError(
        'WORK_ORDER_CANCELLED',
        422,
        'The order is cancelled: nothing of it changes again but its comments',
      );
    case 'conflict':
      return new ApiError('CONFLICT', 409, 'The order changed since it was read; read it again');
    case 'forbidden':
      return new ApiError('FORBIDDEN', 403, `Missing permission: ${refusal.permission}`);
    case 'invalid':
      return new ApiError('VALIDATION_FAILED', 400, refusal.message);
    case 'client-not-found':
      return new ApiError('CLIENT_NOT_FOUND', 422, 'No such client');
    case 'client-archived':
      return new ApiError(
        'CLIENT_ARCHIVED',
        422,
        'The client is archived: restore it, or choose another',
      );
    case 'vehicle-not-found':
      return new ApiError('VEHICLE_NOT_FOUND', 422, 'No such vehicle');
    case 'vehicle-archived':
      return new ApiError(
        'VEHICLE_ARCHIVED',
        422,
        'The vehicle is archived: restore it, or choose another',
      );
    case 'vehicle-not-of-client':
      return new ApiError(
        'VEHICLE_NOT_OF_CLIENT',
        422,
        'The vehicle belongs to another client: choose one of this client',
      );
    case 'assignee-not-allowed':
      return new ApiError(
        'ASSIGNEE_NOT_ALLOWED',
        422,
        'An assignee is not an active user who sees work orders: choose one of GET /work-orders/assignees',
      );
    case 'reason-required':
      return new ApiError(
        'REASON_REQUIRED',
        422,
        'A reading is lower than the one before it, or higher than the one after it: give a reason',
      );
  }
}

/** What a use case did, or the error its refusal answers. */
function answer<T>(outcome: Outcome<T>): T {
  if (outcome.kind !== 'done') throw refusalError(outcome);
  return outcome.value;
}

/**
 * Work orders (spec §9.4, §9.5, docs/modules/work-orders.md): intake, the list and the card, the
 * order's fields, lines, assignments, statuses, estimates, closing, comments and histories.
 */
export const workOrdersRoutes: FastifyPluginAsyncZod<ApiContext> = (app, { db, clock }) => {
  app.route({
    method: 'GET',
    url: '/work-orders',
    config: { access: { requires: ['work_orders.read'] } },
    schema: {
      operationId: 'listWorkOrders',
      summary: 'Work orders, a page at a time, newest first',
      description:
        'The open orders unless status says otherwise. Without work_orders.read_all, only the orders the caller is assigned to or created, and the closed orders of a vehicle with an open order assigned to them, whose client is then null. A query of digits puts the order with that number first, on the first page.',
      tags: ['work-orders'],
      querystring: workOrderListQuery,
      response: { 200: workOrderPage, default: errorResponse },
    },
    handler: (request) => listWorkOrders(db, callerOf(request), request.query, clock()),
  });

  app.route({
    method: 'POST',
    url: '/work-orders',
    config: { access: { requires: ['work_orders.read', 'work_orders.create'] } },
    schema: {
      operationId: 'createWorkOrder',
      summary: 'Creates a work order: an intake, or a draft',
      description:
        "create_work_order (WO-002, WO-003). Posts once per Idempotency-Key, and takes the workshop's next number. The vehicle must belong to the client: VEHICLE_NOT_OF_CLIENT otherwise; an unknown or archived client or vehicle is CLIENT_NOT_FOUND, CLIENT_ARCHIVED, VEHICLE_NOT_FOUND or VEHICLE_ARCHIVED. Assignees need work_orders.assign, and readings readings.create, and readings.lower with a reason for one out of order (FORBIDDEN, REASON_REQUIRED). A refusal saves nothing: no order, no number, no reading.",
      tags: ['work-orders'],
      headers: idempotencyHeaders,
      body: createWorkOrderRequest,
      response: { 201: workOrder, default: errorResponse },
    },
    handler: (request, reply) => {
      const created = answer(
        createWorkOrder(db, callerOf(request), request.body, {
          key: request.headers[IDEMPOTENCY_KEY_HEADER],
          now: clock(),
        }),
      );
      void reply.code(201);
      return created;
    },
  });

  app.route({
    method: 'GET',
    url: '/work-orders/assignees',
    config: { access: { requires: ['work_orders.read'] } },
    schema: {
      operationId: 'listWorkOrderAssignees',
      summary: 'The users an order can be given to',
      description:
        'The active users who hold work_orders.read, or a code that implies it, in name order.',
      tags: ['work-orders'],
      response: { 200: assignableUsers, default: errorResponse },
    },
    handler: (request) => assigneesOf(db, callerOf(request).workshopId),
  });

  app.route({
    method: 'GET',
    url: '/work-orders/:workOrderId',
    config: { access: { requires: ['work_orders.read'] } },
    schema: {
      operationId: 'getWorkOrder',
      summary: 'A work order: the card',
      description:
        "In any status. Another workshop's order, and one the caller does not see, is NOT_FOUND.",
      tags: ['work-orders'],
      params: workOrderParams,
      response: { 200: workOrder, default: errorResponse },
    },
    handler: (request) =>
      answer(outcomeOf(() => cardOf(db, callerOf(request), request.params.workOrderId, clock()))),
  });

  app.route({
    method: 'PATCH',
    url: '/work-orders/:workOrderId',
    config: { access: { requires: ['work_orders.read', 'work_orders.edit'] } },
    schema: {
      operationId: 'updateWorkOrder',
      summary: "Changes the fields sent of an order's header",
      description: `The version must be the one the client read, or the answer is CONFLICT, even for an edit that changes nothing. The condition is fixed once the order is accepted: VALIDATION_FAILED. ${OPEN_ONLY} ${CARD}`,
      tags: ['work-orders'],
      params: workOrderParams,
      body: updateWorkOrderRequest,
      response: { 200: workOrder, default: errorResponse },
    },
    handler: (request) =>
      answer(
        updateWorkOrder(db, callerOf(request), request.params.workOrderId, request.body, clock()),
      ),
  });

  app.route({
    method: 'PUT',
    url: '/work-orders/:workOrderId/assignments',
    config: { access: { requires: ['work_orders.read', 'work_orders.assign'] } },
    schema: {
      operationId: 'setWorkOrderAssignments',
      summary: 'Replaces the responsible person and the performers',
      description: `Each user added, or kept in a new role, must be active and see work orders: ASSIGNEE_NOT_ALLOWED otherwise. A request that changes nothing answers with the order as it is, whatever its version; otherwise the version must be the one the client read (CONFLICT). ${OPEN_ONLY} ${CARD} The answer is the card as the change left it, even when the caller can no longer see the order, whose next GET or PUT then gets NOT_FOUND.`,
      tags: ['work-orders'],
      params: workOrderParams,
      body: setWorkOrderAssignmentsRequest,
      response: { 200: workOrder, default: errorResponse },
    },
    handler: (request) =>
      answer(
        setAssignments(db, callerOf(request), request.params.workOrderId, request.body, clock()),
      ),
  });

  app.route({
    method: 'POST',
    url: '/work-orders/:workOrderId/items',
    config: { access: { requires: ['work_orders.read', 'work_orders.edit'] } },
    schema: {
      operationId: 'addWorkOrderItem',
      summary: 'Adds a line',
      description: `Posts once per Idempotency-Key, with the version the client read (CONFLICT). A price or a discount needs work_orders.prices (FORBIDDEN), but for a price-list line at its list price. An unknown service is SERVICE_NOT_FOUND, and an archived one SERVICE_ARCHIVED; a performer must be assigned to the order (PERFORMER_NOT_ASSIGNED); an order holds at most 300 lines (TOO_MANY_ITEMS). ${OPEN_ONLY} ${CARD}`,
      tags: ['work-orders'],
      params: workOrderParams,
      headers: idempotencyHeaders,
      body: addWorkOrderItemRequest,
      response: { 200: workOrder, default: errorResponse },
    },
    handler: notYet(LINES),
  });

  app.route({
    method: 'PATCH',
    url: '/work-orders/:workOrderId/items/:itemId',
    config: { access: { requires: ['work_orders.read', 'work_orders.edit'] } },
    schema: {
      operationId: 'updateWorkOrderItem',
      summary: 'Changes the fields sent of a line',
      description: `With the version of the order the client read (CONFLICT). A new price or discount needs work_orders.prices (FORBIDDEN). A price-list line keeps its name and unit, and a material line has no performer: VALIDATION_FAILED. A line not of the order is NOT_FOUND. ${OPEN_ONLY} ${CARD}`,
      tags: ['work-orders'],
      params: workOrderItemParams,
      body: updateWorkOrderItemRequest,
      response: { 200: workOrder, default: errorResponse },
    },
    handler: notYet(LINES),
  });

  app.route({
    method: 'DELETE',
    url: '/work-orders/:workOrderId/items/:itemId',
    config: { access: { requires: ['work_orders.read', 'work_orders.edit'] } },
    schema: {
      operationId: 'removeWorkOrderItem',
      summary: 'Removes a line',
      description: `With the version of the order the client read, as a query parameter (CONFLICT). A line already gone, or not of the order, is NOT_FOUND. ${OPEN_ONLY} ${CARD}`,
      tags: ['work-orders'],
      params: workOrderItemParams,
      querystring: removeWorkOrderItemQuery,
      response: { 200: workOrder, default: errorResponse },
    },
    handler: notYet(LINES),
  });

  app.route({
    method: 'POST',
    url: '/work-orders/:workOrderId/status',
    config: { access: { requires: ['work_orders.read', 'work_orders.status'] } },
    schema: {
      operationId: 'changeWorkOrderStatus',
      summary: 'Moves an order to another status',
      description: `change_work_order_status (WO-004, WO-008). A move the rules don't allow is TRANSITION_NOT_ALLOWED; on_hold needs a reason (REASON_REQUIRED); accepting a draft needs work_orders.create as well (FORBIDDEN). Moving an order to the status it has answers with it as it is, whatever its version; otherwise the version must be the one the client read (CONFLICT). ${OPEN_ONLY} ${CARD}`,
      tags: ['work-orders'],
      params: workOrderParams,
      body: changeWorkOrderStatusRequest,
      response: { 200: workOrder, default: errorResponse },
    },
    handler: notYet(STATUSES),
  });

  app.route({
    method: 'POST',
    url: '/work-orders/:workOrderId/cancel',
    config: { access: { requires: ['work_orders.read', 'work_orders.cancel'] } },
    schema: {
      operationId: 'cancelWorkOrder',
      summary: 'Cancels an order',
      description: `With a reason (REASON_REQUIRED) and the version the client read (CONFLICT). An order cancelled already answers as it is, whatever its version; a closed one is WORK_ORDER_CLOSED. A cancelled order keeps its number, lines and history. ${CARD}`,
      tags: ['work-orders'],
      params: workOrderParams,
      body: cancelWorkOrderRequest,
      response: { 200: workOrder, default: errorResponse },
    },
    handler: notYet(STATUSES),
  });

  app.route({
    method: 'GET',
    url: '/work-orders/:workOrderId/status-history',
    config: { access: { requires: ['work_orders.read'] } },
    schema: {
      operationId: 'listWorkOrderStatusHistory',
      summary: "An order's status history, newest first",
      description: 'Each change, with its author and its reason.',
      tags: ['work-orders'],
      params: workOrderParams,
      querystring: workOrderHistoryQuery,
      response: { 200: workOrderStatusPage, default: errorResponse },
    },
    handler: notYet(STATUSES),
  });

  app.route({
    method: 'POST',
    url: '/work-orders/:workOrderId/approvals',
    config: { access: { requires: ['work_orders.read', 'work_orders.approve'] } },
    schema: {
      operationId: 'recordWorkOrderApproval',
      summary: "Records the client's decision on the estimate",
      description: `approve_estimate (WO-009). Posts once per Idempotency-Key, with the version the client read (CONFLICT), and stores the next estimate version: the total and the lines, approved or declined. An order without lines is ESTIMATE_EMPTY, and one with a line without a price ITEM_UNPRICED. It raises no version, and changes no status. ${OPEN_ONLY} ${CARD}`,
      tags: ['work-orders'],
      params: workOrderParams,
      headers: idempotencyHeaders,
      body: recordWorkOrderApprovalRequest,
      response: { 201: workOrder, default: errorResponse },
    },
    handler: notYet(LINES),
  });

  app.route({
    method: 'GET',
    url: '/work-orders/:workOrderId/approvals',
    config: { access: { requires: ['work_orders.read'] } },
    schema: {
      operationId: 'listWorkOrderApprovals',
      summary: "An order's estimate versions, newest first",
      description: 'Each with its decision, method, amount and lines, as they were.',
      tags: ['work-orders'],
      params: workOrderParams,
      querystring: workOrderHistoryQuery,
      response: { 200: workOrderApprovalPage, default: errorResponse },
    },
    handler: notYet(LINES),
  });

  app.route({
    method: 'POST',
    url: '/work-orders/:workOrderId/close',
    config: { access: { requires: ['work_orders.read', 'work_orders.close'] } },
    schema: {
      operationId: 'closeWorkOrder',
      summary: 'Closes a ready order: the handover',
      description: `close_work_order. Posts once per Idempotency-Key, with the version the client read (CONFLICT). Only a ready order closes (TRANSITION_NOT_ALLOWED); it needs a responsible person (RESPONSIBLE_REQUIRED) and a price on every line (ITEM_UNPRICED). The total is frozen, and nothing of the order changes again but its comments. Closing records no payment. ${OPEN_ONLY} ${CARD}`,
      tags: ['work-orders'],
      params: workOrderParams,
      headers: idempotencyHeaders,
      body: versionRequest,
      response: { 200: workOrder, default: errorResponse },
    },
    handler: notYet(LINES),
  });

  app.route({
    method: 'GET',
    url: '/work-orders/:workOrderId/comments',
    config: { access: { requires: ['work_orders.read'] } },
    schema: {
      operationId: 'listWorkOrderComments',
      summary: "An order's comments, newest first",
      description: 'Each with its author. Comments are never changed or removed.',
      tags: ['work-orders'],
      params: workOrderParams,
      querystring: workOrderHistoryQuery,
      response: { 200: workOrderCommentPage, default: errorResponse },
    },
    handler: notYet(COMMENTS),
  });

  app.route({
    method: 'POST',
    url: '/work-orders/:workOrderId/comments',
    config: { access: { requires: ['work_orders.read', 'work_orders.comment'] } },
    schema: {
      operationId: 'addWorkOrderComment',
      summary: 'Comments on an order',
      description:
        'Posts once per Idempotency-Key. An order in any status takes comments, a closed or cancelled one too; they never change the order or its version. An order the caller does not see is NOT_FOUND.',
      tags: ['work-orders'],
      params: workOrderParams,
      headers: idempotencyHeaders,
      body: addWorkOrderCommentRequest,
      response: { 201: workOrderComment, default: errorResponse },
    },
    handler: notYet(COMMENTS),
  });

  app.route({
    method: 'GET',
    url: '/work-orders/:workOrderId/changes',
    config: { access: { requires: ['work_orders.read', 'audit.read'] } },
    schema: {
      operationId: 'listWorkOrderChanges',
      summary: "An order's change log, newest first",
      description:
        "The order's audit entries, with their authors. Fields that can hold personal data show that they changed, not their values.",
      tags: ['work-orders'],
      params: workOrderParams,
      querystring: workOrderHistoryQuery,
      response: { 200: workOrderChangePage, default: errorResponse },
    },
    handler: notYet(COMMENTS),
  });

  return Promise.resolve();
};
