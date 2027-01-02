import { describe, expect, it } from 'vitest';
import { presetPermissions, withImpliedPermissions, type Preset } from './permissions.ts';
import { SERVICE_UNITS } from './services.ts';
import {
  canMoveTo,
  DISCOUNT_BP_MAX,
  HOLDABLE_STATUSES,
  isItemUnit,
  isOpenStatus,
  isOverdue,
  isWorkOrderStatus,
  isWorkOrderType,
  ITEM_PRICE_MAX,
  ITEM_QUANTITY_MAX,
  ITEM_UNITS,
  lineAmounts,
  nextStatuses,
  OPEN_WORK_ORDER_STATUSES,
  orderSums,
  statusChangePermissions,
  statusTargets,
  WORK_ORDER_ITEMS_MAX,
  WORK_ORDER_STATUSES,
  WORK_ORDER_TYPES,
  WORK_STAGES,
  type WorkOrderStatus,
} from './work-orders.ts';

describe('the types of work order', () => {
  it('are the six of spec §9.4, known by their codes', () => {
    expect(WORK_ORDER_TYPES).toEqual([
      'repair',
      'maintenance',
      'tuning',
      'tire_service',
      'diagnostics',
      'other',
    ]);
    for (const type of WORK_ORDER_TYPES) expect(isWorkOrderType(type)).toBe(true);
    expect(isWorkOrderType('painting')).toBe(false);
    expect(isWorkOrderType('toString')).toBe(false);
  });
});

describe('the statuses of a work order', () => {
  it('are the eleven of spec §9.4, with the work stages and the open ones among them', () => {
    expect(WORK_ORDER_STATUSES).toHaveLength(11);
    for (const status of WORK_ORDER_STATUSES) expect(isWorkOrderStatus(status)).toBe(true);
    expect(isWorkOrderStatus('paused')).toBe(false);
    expect(isWorkOrderStatus('toString')).toBe(false);
    expect(WORK_STAGES).toEqual([
      'diagnostics',
      'awaiting_approval',
      'awaiting_parts',
      'in_progress',
    ]);
    expect(OPEN_WORK_ORDER_STATUSES).toEqual(
      WORK_ORDER_STATUSES.filter((status) => status !== 'closed' && status !== 'cancelled'),
    );
    expect(HOLDABLE_STATUSES).toEqual(['accepted', ...WORK_STAGES, 'quality_check', 'ready']);
  });
});

/**
 * The spec's table of moves, written out apart from the code (docs/modules/work-orders.md,
 * Statuses), for an order in FROM, held from HELD_FROM while on hold.
 */
function allowedBySpec(from: WorkOrderStatus, to: WorkOrderStatus, heldFrom: string | null) {
  const stages: readonly string[] = WORK_STAGES;
  if (from === to || from === 'closed' || from === 'cancelled') return false;
  // Any status but closed and cancelled may be cancelled, with a reason.
  if (to === 'cancelled') return true;
  // accepted, a work stage, quality_check or ready may be put on hold, with a reason.
  if (to === 'on_hold') return (HOLDABLE_STATUSES as readonly string[]).includes(from);
  switch (from) {
    case 'draft':
      return to === 'accepted';
    case 'accepted':
      return stages.includes(to);
    case 'quality_check':
      return to === 'ready' || stages.includes(to);
    case 'ready':
      return to === 'closed' || stages.includes(to);
    case 'on_hold':
      return to === heldFrom || stages.includes(to);
    default:
      // A work stage: another work stage, or the quality check.
      return stages.includes(to) || to === 'quality_check';
  }
}

describe('the moves between statuses', () => {
  const held = (heldFrom: string) => ({ status: 'on_hold', heldFrom });

  it('follow the table of the spec, for every pair of statuses and every status held from', () => {
    for (const from of WORK_ORDER_STATUSES) {
      const heldFroms = from === 'on_hold' ? HOLDABLE_STATUSES : [null];
      for (const heldFrom of heldFroms) {
        for (const to of WORK_ORDER_STATUSES) {
          expect(
            canMoveTo({ status: from, heldFrom }, to),
            `${from}${heldFrom === null ? '' : ` from ${heldFrom}`} to ${to}`,
          ).toBe(allowedBySpec(from, to, heldFrom));
        }
      }
    }
  });

  it('take a draft only to its intake, or cancel it (criterion 9)', () => {
    expect(statusTargets({ status: 'draft', heldFrom: null })).toEqual(['accepted', 'cancelled']);
    expect(canMoveTo({ status: 'draft', heldFrom: null }, 'in_progress')).toBe(false);
  });

  it('reach ready only through the quality check (decision 6)', () => {
    for (const stage of WORK_STAGES) {
      expect(canMoveTo({ status: stage, heldFrom: null }, 'ready')).toBe(false);
      expect(canMoveTo({ status: stage, heldFrom: null }, 'quality_check')).toBe(true);
    }
    expect(canMoveTo({ status: 'accepted', heldFrom: null }, 'quality_check')).toBe(false);
    expect(canMoveTo({ status: 'quality_check', heldFrom: null }, 'ready')).toBe(true);
    // A failed check goes back to work.
    expect(canMoveTo({ status: 'quality_check', heldFrom: null }, 'in_progress')).toBe(true);
  });

  it('never go back to accepted, but resume an order held from it (decision 11)', () => {
    for (const status of WORK_ORDER_STATUSES) {
      expect(canMoveTo({ status, heldFrom: null }, 'accepted'), status).toBe(status === 'draft');
    }
    expect(canMoveTo(held('accepted'), 'accepted')).toBe(true);
    expect(canMoveTo(held('in_progress'), 'accepted')).toBe(false);
  });

  it('resume an order on hold where it was, or take it to a work stage, once each', () => {
    expect(statusTargets(held('awaiting_parts'))).toEqual([...WORK_STAGES, 'cancelled']);
    expect(statusTargets(held('ready'))).toEqual([...WORK_STAGES, 'ready', 'cancelled']);
    expect(statusTargets(held('quality_check'))).toEqual([
      ...WORK_STAGES,
      'quality_check',
      'cancelled',
    ]);
    // A status it can't have been held from takes it nowhere but to work.
    expect(statusTargets(held('closed'))).toEqual([...WORK_STAGES, 'cancelled']);
    expect(statusTargets({ status: 'on_hold', heldFrom: null })).toEqual([
      ...WORK_STAGES,
      'cancelled',
    ]);
  });

  it('close only a ready order, and cancel any order but a closed or cancelled one', () => {
    for (const status of WORK_ORDER_STATUSES) {
      expect(canMoveTo({ status, heldFrom: null }, 'closed'), status).toBe(status === 'ready');
    }
    expect(statusTargets({ status: 'closed', heldFrom: null })).toEqual([]);
    expect(statusTargets({ status: 'cancelled', heldFrom: null })).toEqual([]);
  });

  it('take an order nowhere from a status this release does not know', () => {
    expect(statusTargets({ status: 'teleported', heldFrom: null })).toEqual([]);
    expect(canMoveTo({ status: 'teleported', heldFrom: null }, 'cancelled')).toBe(false);
  });
});

describe('the permissions of a move', () => {
  it('are work_orders.status, with work_orders.create to accept a draft, and their own codes to close and cancel', () => {
    expect(statusChangePermissions('draft', 'accepted')).toEqual([
      'work_orders.status',
      'work_orders.create',
    ]);
    // Resuming an order held from accepted is no intake.
    expect(statusChangePermissions('on_hold', 'accepted')).toEqual(['work_orders.status']);
    expect(statusChangePermissions('in_progress', 'quality_check')).toEqual(['work_orders.status']);
    expect(statusChangePermissions('ready', 'closed')).toEqual(['work_orders.close']);
    expect(statusChangePermissions('draft', 'cancelled')).toEqual(['work_orders.cancel']);
  });
});

describe('nextStatuses', () => {
  const of = (preset: Preset) => withImpliedPermissions(presetPermissions(preset));

  it('gives the mechanic the work stages, the check and a hold on an order in progress (criterion 10)', () => {
    expect(nextStatuses({ status: 'in_progress', heldFrom: null }, of('mechanic'))).toEqual([
      'diagnostics',
      'awaiting_approval',
      'awaiting_parts',
      'quality_check',
      'on_hold',
    ]);
  });

  it('lets the mechanic who did the work pass the quality check (decision 6)', () => {
    expect(nextStatuses({ status: 'quality_check', heldFrom: null }, of('mechanic'))).toEqual([
      ...WORK_STAGES,
      'ready',
      'on_hold',
    ]);
  });

  it('gives the receptionist closing and cancelling too, on a ready order (criterion 10)', () => {
    expect(nextStatuses({ status: 'ready', heldFrom: null }, of('receptionist'))).toEqual([
      ...WORK_STAGES,
      'closed',
      'on_hold',
      'cancelled',
    ]);
  });

  it('lets only intake accept a draft: not the mechanic (criterion 4)', () => {
    const draft = { status: 'draft', heldFrom: null };

    expect(nextStatuses(draft, of('mechanic'))).toEqual([]);
    expect(nextStatuses(draft, of('receptionist'))).toEqual(['accepted', 'cancelled']);
    expect(nextStatuses(draft, new Set(['work_orders.status']))).toEqual([]);
  });

  it('lists the status an order was held from once, where resuming takes it (criterion 10)', () => {
    expect(nextStatuses({ status: 'on_hold', heldFrom: 'awaiting_parts' }, of('mechanic'))).toEqual(
      WORK_STAGES,
    );
  });

  it('gives finance and the seller none, and the owner every move', () => {
    for (const status of WORK_ORDER_STATUSES) {
      const order = { status, heldFrom: status === 'on_hold' ? 'accepted' : null };
      expect(nextStatuses(order, of('finance')), status).toEqual([]);
      expect(nextStatuses(order, of('seller')), status).toEqual([]);
      expect(nextStatuses(order, of('owner')), status).toEqual(statusTargets(order));
    }
  });

  it('gives none from a status this release does not know', () => {
    expect(nextStatuses({ status: 'teleported', heldFrom: null }, of('owner'))).toEqual([]);
  });
});

describe('isOpenStatus', () => {
  it('counts every status but closed and cancelled, and none this release does not know', () => {
    expect(WORK_ORDER_STATUSES.filter(isOpenStatus)).toEqual(OPEN_WORK_ORDER_STATUSES);
    expect(isOpenStatus('teleported')).toBe(false);
  });
});

describe('isOverdue (criterion 40)', () => {
  const today = '2027-01-02';
  const due = (status: string, dueOn: string | null, heldFrom: string | null = null) =>
    isOverdue({ status, heldFrom, dueOn }, today);

  it('is an open order due before today', () => {
    expect(due('in_progress', '2027-01-01')).toBe(true);
    expect(due('draft', '2026-12-15')).toBe(true);
    expect(due('on_hold', '2027-01-01', 'awaiting_parts')).toBe(true);
  });

  it('is no order due today or later, and none without a due date', () => {
    expect(due('in_progress', today)).toBe(false);
    expect(due('in_progress', '2027-01-03')).toBe(false);
    expect(due('in_progress', null)).toBe(false);
  });

  it('is no order whose work is done: ready, on hold from ready, closed or cancelled', () => {
    expect(due('ready', '2027-01-01')).toBe(false);
    expect(due('on_hold', '2027-01-01', 'ready')).toBe(false);
    expect(due('closed', '2027-01-01')).toBe(false);
    expect(due('cancelled', '2027-01-01')).toBe(false);
    expect(due('teleported', '2027-01-01')).toBe(false);
  });
});

describe('the units of a line', () => {
  it("are the services' units and liter", () => {
    expect(ITEM_UNITS).toEqual([...SERVICE_UNITS, 'liter']);
    for (const unit of ITEM_UNITS) expect(isItemUnit(unit)).toBe(true);
    expect(isItemUnit('litre')).toBe(false);
    expect(isItemUnit('toString')).toBe(false);
  });
});

describe('lineAmounts', () => {
  it('rounds each line once, half up, to the kopeck (criterion 13)', () => {
    expect(lineAmounts({ price: 33_333, quantity: 1000, discountBp: 1000 })).toEqual({
      undiscounted: 33_333,
      discount: 3333,
      amount: 30_000,
    });
    expect(lineAmounts({ price: 150_000, quantity: 1500, discountBp: 0 })).toEqual({
      undiscounted: 225_000,
      discount: 0,
      amount: 225_000,
    });
    expect(lineAmounts({ price: 1, quantity: 500, discountBp: 0 })).toEqual({
      undiscounted: 1,
      discount: 0,
      amount: 1,
    });
  });

  it('rounds the amount and the undiscounted amount half up, each on its own', () => {
    expect(lineAmounts({ price: 1, quantity: 499, discountBp: 0 }).amount).toBe(0);
    expect(lineAmounts({ price: 3, quantity: 500, discountBp: 0 }).amount).toBe(2);
    expect(lineAmounts({ price: 12_345, quantity: 333, discountBp: 750 })).toEqual({
      undiscounted: 4111,
      discount: 308,
      amount: 3803,
    });
    // 99.5 kopecks round to 100, so a discount of 0.5% comes to no kopeck.
    expect(lineAmounts({ price: 100, quantity: 1000, discountBp: 50 })).toEqual({
      undiscounted: 100,
      discount: 0,
      amount: 100,
    });
  });

  it('gives nothing for a price of 0, and a discount of the whole for 100%', () => {
    expect(lineAmounts({ price: 0, quantity: 2000, discountBp: 0 })).toEqual({
      undiscounted: 0,
      discount: 0,
      amount: 0,
    });
    expect(lineAmounts({ price: 150_000, quantity: 1000, discountBp: DISCOUNT_BP_MAX })).toEqual({
      undiscounted: 150_000,
      discount: 150_000,
      amount: 0,
    });
  });

  it('stays exact at the largest price and quantity, whose product passes 2^53', () => {
    const largest = { price: ITEM_PRICE_MAX, quantity: ITEM_QUANTITY_MAX };

    expect(lineAmounts({ ...largest, discountBp: 0 }).amount).toBe(9_999_999_999_000);
    expect(lineAmounts({ ...largest, discountBp: 1 }).amount).toBe(9_998_999_999_000);
    expect(lineAmounts({ ...largest, discountBp: 750 })).toEqual({
      undiscounted: 9_999_999_999_000,
      discount: 749_999_999_925,
      amount: 9_249_999_999_075,
    });
  });

  it.each([
    { price: -1, quantity: 1000, discountBp: 0 },
    { price: 1.5, quantity: 1000, discountBp: 0 },
    { price: ITEM_PRICE_MAX + 1, quantity: 1000, discountBp: 0 },
    { price: Number.NaN, quantity: 1000, discountBp: 0 },
    { price: 100, quantity: 0, discountBp: 0 },
    { price: 100, quantity: ITEM_QUANTITY_MAX + 1, discountBp: 0 },
    { price: 100, quantity: 0.5, discountBp: 0 },
    { price: 100, quantity: 1000, discountBp: -1 },
    { price: 100, quantity: 1000, discountBp: DISCOUNT_BP_MAX + 1 },
  ])('refuses a line outside its limits: %j', (line) => {
    expect(() => lineAmounts(line)).toThrow(RangeError);
  });
});

describe('orderSums', () => {
  it('sums the priced lines with no rounding of its own, and counts those without a price (criterion 13)', () => {
    const sums = orderSums([
      { price: 33_333, quantity: 1000, discountBp: 1000 },
      { price: 150_000, quantity: 1500, discountBp: 0 },
      { price: 1, quantity: 500, discountBp: 0 },
      { price: null, quantity: 2000, discountBp: 0 },
    ]);

    expect(sums).toEqual({ undiscounted: 258_334, discount: 3333, total: 255_001, unpriced: 1 });
  });

  it('is nothing for an order without lines, or with none priced', () => {
    expect(orderSums([])).toEqual({ undiscounted: 0, discount: 0, total: 0, unpriced: 0 });
    expect(orderSums([{ price: null, quantity: 1000, discountBp: 500 }])).toEqual({
      undiscounted: 0,
      discount: 0,
      total: 0,
      unpriced: 1,
    });
  });

  it('stays a safe integer for the most lines at the largest price and quantity', () => {
    const line = { price: ITEM_PRICE_MAX, quantity: ITEM_QUANTITY_MAX, discountBp: 0 };

    const { total } = orderSums(Array.from({ length: WORK_ORDER_ITEMS_MAX }, () => line));

    expect(total).toBe(2_999_999_999_700_000);
    expect(Number.isSafeInteger(total)).toBe(true);
  });
});
