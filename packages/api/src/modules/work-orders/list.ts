import type {
  ScanResolveResponse,
  WorkOrderListQuery,
  WorkOrderPage,
} from '@motoservice/contracts';
import { schema, type Sqlite } from '@motoservice/db';
import { OPEN_WORK_ORDER_STATUSES, searchWords, type ScannedCode } from '@motoservice/domain';
import { and, eq, inArray, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import type { Caller } from '../../platform/auth/caller.ts';
import { ApiError } from '../../platform/errors.ts';
import { decodeCursor, encodeCursor, pageLimit } from '../../platform/paging.ts';
import { clientSearch } from '../clients/clients.ts';
import { vehicleSearch } from '../vehicles/vehicles.ts';
import { findOrder, findOrders, listItemsOf } from './card.ts';
import { scopeOf } from './orders.ts';

const { workOrders } = schema;

/** The statuses a list's `status` names: every one for `all`, or those it lists. */
function statusesOf(status: string): readonly string[] | undefined {
  switch (status) {
    case 'all':
      return undefined;
    case 'open':
      return OPEN_WORK_ORDER_STATUSES;
    // The open ones but drafts, as the app's list of one's own orders asks.
    case 'active':
      return OPEN_WORK_ORDER_STATUSES.filter((each) => each !== 'draft');
    default:
      return status.split(',');
  }
}

/** The orders USER_ID is assigned to, as the responsible person or a performer. */
function assignedTo(userId: string): SQL {
  return sql`EXISTS (
    SELECT 1 FROM work_order_assignments AS assigned
    WHERE assigned.workshop_id = work_orders.workshop_id
      AND assigned.work_order_id = work_orders.id
      AND assigned.user_id = ${userId}
  )`;
}

/** A number typed to find an order by: digits, after an optional numero sign or #. */
const NUMBER_QUERY = /^(?:([#\u2116])\s*)?(\d+)$/u;

/** The most digits a number can have to be read exactly: numbers are safe integers. */
const NUMBER_MAX_DIGITS = 15;

/** What a search finds, and the number of the order that comes first on the first page. */
interface Search {
  readonly condition: SQL | undefined;
  readonly first: number | undefined;
}

/**
 * What the search TEXT finds (docs/modules/work-orders.md, API, the list): an order by its number,
 * digits matched exactly, after an optional numero sign or #; by its client, as client search
 * finds one; or by its vehicle, as vehicle search finds one, archived clients and vehicles too. A
 * query of digits alone tries all three, and the order with that number comes first. The search by
 * the client leaves out the orders outside FULL, those the caller sees only as a vehicle's history,
 * whose client may be a previous owner (decision 15).
 */
function searchOf(text: string, full: SQL): Search {
  if (searchWords(text).length === 0) return { condition: undefined, first: undefined };
  const byClient = clientSearch(text);
  const others = or(byClient === undefined ? undefined : and(byClient, full), vehicleSearch(text));
  const typed = NUMBER_QUERY.exec(text);
  const digits = typed?.[2];
  if (typed === null || digits === undefined) return { condition: others, first: undefined };
  const number = digits.length > NUMBER_MAX_DIGITS ? undefined : Number(digits);
  const exact = number === undefined ? undefined : eq(workOrders.number, number);
  // With a numero sign or #, the number alone.
  if (typed[1] !== undefined) return { condition: exact ?? sql`0`, first: undefined };
  return { condition: or(exact, others), first: number };
}

/**
 * Where a page of the list starts, below the number KEY of the last order on the page before; ''
 * for a page after one that showed only the order its number was searched for, which starts from
 * the newest again.
 */
function belowNumber(key: string): number | undefined {
  if (key === '') return undefined;
  const number = /^\d{1,15}$/.test(key) ? Number(key) : Number.NaN;
  if (!Number.isSafeInteger(number)) {
    throw new ApiError(
      'BAD_REQUEST',
      400,
      'The cursor is not one this list gave for these filters: read the first page again',
    );
  }
  return number;
}

/**
 * A page of the work orders CALLER sees at NOW (docs/modules/work-orders.md, API), newest first by
 * number: the open ones unless `status` says otherwise, of the types, the assignee, the client and
 * the vehicle asked for, that the search finds. Without work_orders.read_all, only their scope
 * (decision 5), with no client on the orders they see only as a vehicle's history (decision 15). A
 * search of digits alone puts the order with that number first, on the first page only: the pages
 * after it leave it out, and every other order shows once.
 */
export function listWorkOrders(
  db: Sqlite,
  caller: Caller,
  query: WorkOrderListQuery,
  now: number,
): WorkOrderPage {
  const text = query.query?.trim() ?? '';
  const status = query.status ?? 'open';
  const statuses = statusesOf(status);
  const types = query.type?.split(',');
  const assigneeId = query.assigneeId === 'me' ? caller.user.id : query.assigneeId;
  // The list's name too, so that no other list's cursor is read as this one's.
  const filters = {
    list: 'work-orders',
    query: text === '' ? undefined : text,
    status,
    type: query.type,
    assigneeId: query.assigneeId,
    clientId: query.clientId,
    vehicleId: query.vehicleId,
  };
  const after = decodeCursor(query.cursor, filters);
  const below = after === undefined ? undefined : belowNumber(after.key);
  const limit = pageLimit(query.limit);
  const search = searchOf(text, scopeOf(caller).full);
  const filtered = and(
    statuses === undefined ? undefined : inArray(workOrders.status, [...statuses]),
    types === undefined ? undefined : inArray(workOrders.type, types),
    assigneeId === undefined ? undefined : assignedTo(assigneeId),
    query.clientId === undefined ? undefined : eq(workOrders.clientId, query.clientId),
    query.vehicleId === undefined ? undefined : eq(workOrders.vehicleId, query.vehicleId),
  );
  const first =
    after === undefined && search.first !== undefined
      ? findOrder(db, caller, and(filtered, eq(workOrders.number, search.first)) ?? sql`1`)
      : undefined;
  const restLimit = first === undefined ? limit : limit - 1;
  const rest = findOrders(
    db,
    caller,
    and(
      filtered,
      search.condition,
      search.first === undefined ? undefined : ne(workOrders.number, search.first),
      below === undefined ? undefined : lt(workOrders.number, below),
    ),
    restLimit + 1,
  );
  const shown = rest.slice(0, restLimit);
  const last = shown.at(-1);
  return {
    items: listItemsOf(db, caller, first === undefined ? shown : [first, ...shown], now),
    nextCursor:
      rest.length > restLimit
        ? encodeCursor(
            { key: last === undefined ? '' : String(last.order.number), id: last?.order.id ?? '' },
            filters,
          )
        : null,
  };
}

type ScanMatch = ScanResolveResponse['matches'][number];

/**
 * The work order a workshop label MS1:work_order:<id> names (docs/modules/work-orders.md, API,
 * scanning), in any status, if CALLER sees it; none for any other code. Its title is its number in
 * digits, which the clients show as the order's name.
 */
export function scannedWorkOrders(db: Sqlite, caller: Caller, scanned: ScannedCode): ScanMatch[] {
  if (scanned.kind !== 'workshop_label' || scanned.type !== 'work_order') return [];
  // newId() writes UUIDs in lower case, and a USB scanner may turn the case of letters around:
  // the ID is compared in lower case, which keeps the primary key's index.
  const found = findOrder(db, caller, eq(workOrders.id, scanned.id.toLowerCase()));
  return found === undefined
    ? []
    : [{ entity: 'work_order', id: found.order.id, title: String(found.order.number) }];
}
