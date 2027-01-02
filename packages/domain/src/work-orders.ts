/**
 * Work orders (spec §9.4, docs/modules/work-orders.md): their types, statuses and the moves between
 * them, their lines' kinds and units, and the amounts of lines and orders. The server applies these
 * rules (architecture §9); the clients take the moves an order offers from its card.
 */
import { addMoney, money, subtractMoney, ZERO_MONEY, type Money } from './money.ts';
import type { PermissionCode } from './permissions.ts';
import { SERVICE_PRICE_MAX, SERVICE_UNITS } from './services.ts';

/**
 * The types of work order (WO-004): tuning, tire service and maintenance are types, not modules of
 * their own. A release may add a type: it adds a code here and its name to the catalog, and the
 * database has no CHECK on it. A client shows a type it doesn't know as `other`.
 */
export const WORK_ORDER_TYPES = [
  'repair',
  'maintenance',
  'tuning',
  'tire_service',
  'diagnostics',
  'other',
] as const;

export type WorkOrderType = (typeof WORK_ORDER_TYPES)[number];

const TYPES: ReadonlySet<string> = new Set(WORK_ORDER_TYPES);

export function isWorkOrderType(value: string): value is WorkOrderType {
  return TYPES.has(value);
}

/**
 * The statuses of a work order (WO-004), which a CHECK on `work_orders.status` keeps to these: a
 * draft, the intake (`accepted`), the work stages, the quality check (WO-013), ready for handover,
 * and closed; an order before closing may also be on hold, or cancelled.
 */
export const WORK_ORDER_STATUSES = [
  'draft',
  'accepted',
  'diagnostics',
  'awaiting_approval',
  'awaiting_parts',
  'in_progress',
  'quality_check',
  'ready',
  'closed',
  'on_hold',
  'cancelled',
] as const;

export type WorkOrderStatus = (typeof WORK_ORDER_STATUSES)[number];

const STATUSES: ReadonlySet<string> = new Set(WORK_ORDER_STATUSES);

export function isWorkOrderStatus(value: string): value is WorkOrderStatus {
  return STATUSES.has(value);
}

/**
 * The work stages: an order moves among them freely, and skips those it doesn't need, as
 * maintenance often goes from `accepted` straight to `in_progress`.
 */
export const WORK_STAGES = [
  'diagnostics',
  'awaiting_approval',
  'awaiting_parts',
  'in_progress',
] as const satisfies readonly WorkOrderStatus[];

/**
 * The statuses an order may be put on hold from, which `work_orders.held_from` keeps while it is
 * on hold, so that resuming it goes back there.
 */
export const HOLDABLE_STATUSES = [
  'accepted',
  ...WORK_STAGES,
  'quality_check',
  'ready',
] as const satisfies readonly WorkOrderStatus[];

const HOLDABLE: ReadonlySet<string> = new Set(HOLDABLE_STATUSES);

/**
 * The statuses of an open order: every one but `closed` and `cancelled`, after which the order
 * never changes (decision 7). They are also the statuses the status route takes, since closing and
 * cancelling have routes of their own.
 */
export const OPEN_WORK_ORDER_STATUSES = [
  'draft',
  'accepted',
  ...WORK_STAGES,
  'quality_check',
  'ready',
  'on_hold',
] as const satisfies readonly WorkOrderStatus[];

/**
 * Where each status may go by the rules (docs/modules/work-orders.md, Statuses), before the
 * caller's permissions count:
 * - a draft only to its intake, `accepted`;
 * - nothing else ever goes back to `accepted` (decision 11), but an order put on hold from it,
 *   which `statusTargets` adds;
 * - `ready` only from `quality_check`, which is required (decision 6, WO-013);
 * - `closed` only from `ready`, by closing, and `cancelled` from any status but the two final
 *   ones, by cancelling.
 */
const TRANSITIONS: Readonly<Record<WorkOrderStatus, readonly WorkOrderStatus[]>> = {
  draft: ['accepted', 'cancelled'],
  accepted: [...WORK_STAGES, 'on_hold', 'cancelled'],
  diagnostics: [
    'awaiting_approval',
    'awaiting_parts',
    'in_progress',
    'quality_check',
    'on_hold',
    'cancelled',
  ],
  awaiting_approval: [
    'diagnostics',
    'awaiting_parts',
    'in_progress',
    'quality_check',
    'on_hold',
    'cancelled',
  ],
  awaiting_parts: [
    'diagnostics',
    'awaiting_approval',
    'in_progress',
    'quality_check',
    'on_hold',
    'cancelled',
  ],
  in_progress: [
    'diagnostics',
    'awaiting_approval',
    'awaiting_parts',
    'quality_check',
    'on_hold',
    'cancelled',
  ],
  // A work stage again when the check fails.
  quality_check: [...WORK_STAGES, 'ready', 'on_hold', 'cancelled'],
  // A work stage again when the client finds something at handover.
  ready: [...WORK_STAGES, 'closed', 'on_hold', 'cancelled'],
  // And back to the status it was held from.
  on_hold: [...WORK_STAGES, 'cancelled'],
  closed: [],
  cancelled: [],
};

/** A work order's status, as much as its moves need: its status, and the one it was held from. */
export interface StatusState {
  readonly status: string;
  /** The status it was put on hold from while it is `on_hold`; null otherwise. */
  readonly heldFrom: string | null;
}

/**
 * The statuses an order in STATE may move to by the rules, closing and cancelling included, in the
 * order of WORK_ORDER_STATUSES: an order on hold also back to the status it was held from. None
 * from a status this release doesn't know. Moving to the status it has is no move.
 */
export function statusTargets(state: StatusState): readonly WorkOrderStatus[] {
  if (!isWorkOrderStatus(state.status)) return [];
  const targets = new Set<string>(TRANSITIONS[state.status]);
  if (state.status === 'on_hold' && state.heldFrom !== null && HOLDABLE.has(state.heldFrom)) {
    targets.add(state.heldFrom);
  }
  return WORK_ORDER_STATUSES.filter((status) => targets.has(status));
}

/** Whether the rules let an order in STATE move to TARGET. */
export function canMoveTo(state: StatusState, target: string): boolean {
  return statusTargets(state).some((status) => status === target);
}

/**
 * The permissions a move from FROM to TO needs, beside `work_orders.read`, which every route of
 * work orders requires: closing needs `work_orders.close`; cancelling `work_orders.cancel`
 * (decision 8); accepting a draft, which is intake, `work_orders.create` as well as
 * `work_orders.status`; and any other move `work_orders.status`, the quality check included, which
 * the mechanic who did the work may pass (decision 6).
 */
export function statusChangePermissions(
  from: WorkOrderStatus,
  to: WorkOrderStatus,
): readonly PermissionCode[] {
  if (to === 'closed') return ['work_orders.close'];
  if (to === 'cancelled') return ['work_orders.cancel'];
  if (from === 'draft' && to === 'accepted') return ['work_orders.status', 'work_orders.create'];
  return ['work_orders.status'];
}

/**
 * The card's `nextStatuses`: the statuses a caller who holds PERMISSIONS may move an order in
 * STATE to now, by the rules and their permissions, closing and cancelling included. Closing is
 * listed for a `ready` order whether or not it can close yet: closing then says what is missing.
 */
export function nextStatuses(
  state: StatusState,
  permissions: ReadonlySet<string>,
): readonly WorkOrderStatus[] {
  const from = state.status;
  if (!isWorkOrderStatus(from)) return [];
  return statusTargets(state).filter((to) =>
    statusChangePermissions(from, to).every((code) => permissions.has(code)),
  );
}

const OPEN: ReadonlySet<string> = new Set(OPEN_WORK_ORDER_STATUSES);

/** Whether an order with STATUS is open: neither closed nor cancelled, nor a status unknown here. */
export function isOpenStatus(status: string): boolean {
  return OPEN.has(status);
}

/** A work order, as much as whether it is overdue needs. */
export interface DueState extends StatusState {
  /** The planned due date, YYYY-MM-DD; null for none. */
  readonly dueOn: string | null;
}

/**
 * Whether an order in STATE is overdue on TODAY, a date YYYY-MM-DD in the workshop's time zone
 * (docs/modules/work-orders.md, API): its due date is before today, and it is open but neither
 * `ready` nor on hold from `ready`, whose work is done. One due today isn't overdue yet.
 */
export function isOverdue(state: DueState, today: string): boolean {
  if (state.dueOn === null || state.dueOn >= today || !isOpenStatus(state.status)) return false;
  return state.status !== 'ready' && !(state.status === 'on_hold' && state.heldFrom === 'ready');
}

/**
 * The kinds of work order line (spec §9.5; decision 4): labor, from the price list or typed, and a
 * part, material or consumable, which R1 keeps as free text with no effect on stock.
 */
export const WORK_ORDER_ITEM_KINDS = ['labor', 'material'] as const;

export type WorkOrderItemKind = (typeof WORK_ORDER_ITEM_KINDS)[number];

/**
 * The units of a work order line: every unit of the price list's services, and `liter`, for oils
 * and fluids. A release may add a unit, as for services: the database has no CHECK on it, and a
 * client shows a code it doesn't know as a unit in general.
 */
export const ITEM_UNITS = [...SERVICE_UNITS, 'liter'] as const;

export type ItemUnit = (typeof ITEM_UNITS)[number];

const UNITS: ReadonlySet<string> = new Set(ITEM_UNITS);

export function isItemUnit(value: string): value is ItemUnit {
  return UNITS.has(value);
}

/** How a user is assigned to an order (WO-007): its one responsible person, or a performer. */
export const ASSIGNMENT_TYPES = ['responsible', 'performer'] as const;

export type AssignmentType = (typeof ASSIGNMENT_TYPES)[number];

/** What the client decided on an estimate (WO-009). */
export const ESTIMATE_DECISIONS = ['approved', 'declined'] as const;

export type EstimateDecision = (typeof ESTIMATE_DECISIONS)[number];

/**
 * How the client gave their decision. A release may add a method, such as a signature on a phone
 * (decision 10): the database has no CHECK on it, and a client shows one it doesn't know as another
 * method.
 */
export const APPROVAL_METHODS = ['in_person', 'phone', 'messenger'] as const;

export type ApprovalMethod = (typeof APPROVAL_METHODS)[number];

/** The counter of work order numbers in `document_counters` (WO-001). */
export const WORK_ORDER_COUNTER = 'work_order';

/** The longest a work order's complaint, or the task, may be. */
export const WORK_ORDER_COMPLAINT_MAX_LENGTH = 2000;

/** The longest the condition at intake may be. */
export const WORK_ORDER_CONDITION_MAX_LENGTH = 2000;

/** The longest the diagnostics may be. */
export const WORK_ORDER_DIAGNOSTICS_MAX_LENGTH = 4000;

/** The longest the result may be. */
export const WORK_ORDER_RESULT_MAX_LENGTH = 4000;

/** The longest the recommendations may be. */
export const WORK_ORDER_RECOMMENDATIONS_MAX_LENGTH = 2000;

/** The longest a reason may be: for putting an order on hold, or cancelling it. */
export const WORK_ORDER_REASON_MAX_LENGTH = 500;

/** The longest a comment on an order may be. */
export const WORK_ORDER_COMMENT_MAX_LENGTH = 2000;

/** The longest the comment of a client's decision on an estimate may be. */
export const APPROVAL_COMMENT_MAX_LENGTH = 500;

/** The longest a search query for work orders may be. */
export const WORK_ORDER_QUERY_MAX_LENGTH = 200;

/** The most performers an order may have, beside its one responsible person. */
export const WORK_ORDER_PERFORMERS_MAX = 10;

/** The most lines an order may hold: with the limits below, every sum stays a safe integer. */
export const WORK_ORDER_ITEMS_MAX = 300;

/** The longest a line's name may be. */
export const ITEM_NAME_MAX_LENGTH = 200;

/** The longest a line's comment may be. */
export const ITEM_COMMENT_MAX_LENGTH = 1000;

/** The highest price of a line, in minor units: the price list's, 99,999,999.99 for RUB. */
export const ITEM_PRICE_MAX = SERVICE_PRICE_MAX;

/** The smallest and largest quantity of a line, in thousandths: 0.001 to 1,000 units. */
export const ITEM_QUANTITY_MIN = 1;
export const ITEM_QUANTITY_MAX = 1_000_000;

/** The largest discount, in basis points: 100%. */
export const DISCOUNT_BP_MAX = 10_000;

/** Thousandths in a unit of quantity, and basis points in the whole. */
const THOUSANDTHS = 1000n;
const BASIS_POINTS = 10_000n;

/** A line with a price, as much as its amounts need. */
export interface PricedLine {
  /** Minor units per unit, from 0 to ITEM_PRICE_MAX. */
  readonly price: number;
  /** Thousandths of a unit, from ITEM_QUANTITY_MIN to ITEM_QUANTITY_MAX. */
  readonly quantity: number;
  /** Basis points, from 0 to DISCOUNT_BP_MAX. */
  readonly discountBp: number;
}

/** The amounts of a line, in minor units. */
export interface LineAmounts {
  /** The price times the quantity, rounded half up to the minor unit. */
  readonly undiscounted: Money;
  /** The undiscounted amount less the amount: never below 0. */
  readonly discount: Money;
  /** What the line adds to the total: the discounted amount, rounded once, half up. */
  readonly amount: Money;
}

/** NUMERATOR / DENOMINATOR, both at least 0, rounded half up to a whole number. */
function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (2n * numerator + denominator) / (2n * denominator);
}

function checkWhole(value: number, name: string, min: number, max: number): bigint {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be a whole number from ${min} to ${max}, got ${value}`);
  }
  return BigInt(value);
}

/**
 * The amounts of LINE, with one rounding each (architecture §9; docs/modules/work-orders.md,
 * Lines): its amount is price × quantity / 1000 × (10,000 − discount) / 10,000, computed exactly
 * and rounded once, half up, to the minor unit; its undiscounted amount is price × quantity / 1000,
 * rounded the same way; and its discount is the difference. So 333.33 × 1 with 10% off is
 * 29,999.7 kopecks, rounded to 300.00, with a discount of 33.33. The product inside reaches about
 * 10^20, so it is computed in BigInt; the amounts stay at most 9,999,999,999,000, safe integers.
 * Throws on a price, quantity or discount outside its range.
 */
export function lineAmounts(line: PricedLine): LineAmounts {
  const price = checkWhole(line.price, 'price', 0, ITEM_PRICE_MAX);
  const quantity = checkWhole(line.quantity, 'quantity', ITEM_QUANTITY_MIN, ITEM_QUANTITY_MAX);
  const discountBp = checkWhole(line.discountBp, 'discountBp', 0, DISCOUNT_BP_MAX);
  const gross = price * quantity;
  const undiscounted = money(Number(roundHalfUp(gross, THOUSANDTHS)));
  const amount = money(
    Number(roundHalfUp(gross * (BASIS_POINTS - discountBp), THOUSANDTHS * BASIS_POINTS)),
  );
  return { undiscounted, discount: subtractMoney(undiscounted, amount), amount };
}

/** A line of an order, as much as its sums need: one without a price counts in none. */
export interface OrderLine {
  readonly price: number | null;
  readonly quantity: number;
  readonly discountBp: number;
}

/** The sums of an order's lines, in minor units. */
export interface OrderSums {
  /** The sum of the priced lines' undiscounted amounts. */
  readonly undiscounted: Money;
  /** The sum of their discounts. */
  readonly discount: Money;
  /**
   * The actual total (WO-010): the sum of the priced lines' amounts, with no rounding of its own,
   * which the server keeps in `work_orders.total`.
   */
  readonly total: Money;
  /** How many lines have no price yet (decision 3), and so count in no sum. */
  readonly unpriced: number;
}

/**
 * The sums of LINES. With at most WORK_ORDER_ITEMS_MAX lines within the limits of a line, each sum
 * is at most 2,999,999,999,700,000, about 3.0 × 10^15, under 2^53 ≈ 9.007 × 10^15: exact as a
 * Money, in JavaScript and as Kotlin's Long. Throws on a line outside the limits, as lineAmounts.
 */
export function orderSums(lines: Iterable<OrderLine>): OrderSums {
  let undiscounted = ZERO_MONEY;
  let discount = ZERO_MONEY;
  let total = ZERO_MONEY;
  let unpriced = 0;
  for (const line of lines) {
    if (line.price === null) {
      unpriced += 1;
      continue;
    }
    const each = lineAmounts({ ...line, price: line.price });
    undiscounted = addMoney(undiscounted, each.undiscounted);
    discount = addMoney(discount, each.discount);
    total = addMoney(total, each.amount);
  }
  return { undiscounted, discount, total, unpriced };
}
