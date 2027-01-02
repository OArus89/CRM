import type {
  CreateServiceRequest,
  Service,
  ServiceCategories,
  ServiceListQuery,
  ServicePage,
  UpdateServiceRequest,
} from '@motoservice/contracts';
import {
  isUniqueViolation,
  newId,
  ormOf,
  postOnce,
  recordAudit,
  schema,
  transaction,
  updateVersioned,
  type Sqlite,
} from '@motoservice/db';
import { nameKey, searchWords, singleLine } from '@motoservice/domain';
import { and, asc, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { Caller } from '../../platform/auth/caller.ts';
import { decodeCursor, pageLimit, pageOf } from '../../platform/paging.ts';
import { refusals, type Outcome as OutcomeOf } from '../../platform/refusals.ts';

const { services } = schema;

type ServiceRow = typeof services.$inferSelect;

/** Why a use case of services refused, which its route answers as an error. */
export type Refusal =
  | { readonly kind: 'not-found' }
  | { readonly kind: 'service-archived' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'name-taken' }
  | { readonly kind: 'blank-name' }
  | { readonly kind: 'blank-category' };

/** What a use case did, or why it refused. */
export type Outcome<T> = OutcomeOf<T, Refusal>;

const serviceRefusals = refusals<Refusal>();

/** Refuses with REFUSAL, rolling back what the use case did (platform/refusals.ts). */
const refuse: (refusal: Refusal) => never = serviceRefusals.refuse;

const { outcomeOf } = serviceRefusals;

/** What a service's columns hold, but its workshop, its archive state, its version and times. */
interface Fields {
  readonly name: string;
  readonly nameKey: string;
  readonly category: string | null;
  readonly categoryKey: string;
  readonly description: string | null;
  readonly price: number;
  readonly unit: string;
}

/**
 * The fields an audit entry records, each with its values: a price list holds no personal data
 * (docs/modules/services.md, Audit). The keys follow from the name and the category.
 */
const AUDITED = [
  'name',
  'category',
  'description',
  'price',
  'unit',
] as const satisfies readonly (keyof Fields)[];

type Changes = Record<string, readonly [before: unknown, after: unknown]>;

/**
 * What an audit entry records of the change from BEFORE, or from nothing for a new service, to
 * AFTER: each field that changed, with its old and new values. Empty when nothing did.
 */
function changesOf(before: Fields | null, after: Fields): Changes {
  const changes: Changes = {};
  for (const field of AUDITED) {
    const old = before === null ? null : before[field];
    if (old !== after[field]) changes[field] = [old, after[field]];
  }
  return changes;
}

/** A service as the API answers it. */
function serviceOf(row: ServiceRow): Service {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    description: row.description,
    price: row.price,
    unit: row.unit,
    archivedAt: row.archivedAt,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function rowOf(db: Sqlite, workshopId: string, serviceId: string): ServiceRow | undefined {
  return ormOf(db)
    .select()
    .from(services)
    .where(and(eq(services.workshopId, workshopId), eq(services.id, serviceId)))
    .get();
}

/** The service SERVICE_ID that a use case has just found or written. */
function serviceNow(db: Sqlite, workshopId: string, serviceId: string): Service {
  const row = rowOf(db, workshopId, serviceId);
  if (row === undefined) throw new Error(`The service ${serviceId} is not there`);
  return serviceOf(row);
}

/**
 * A name as a service keeps it: on one line, without what shows as nothing (singleLine). Refuses
 * one that leaves nothing, which the schema let through, as it holds only such characters.
 */
function nameOf(sent: string): string {
  const name = singleLine(sent);
  if (name === '') refuse({ kind: 'blank-name' });
  return name;
}

/** A description as a service keeps it: as typed, or null when there is nothing to see in it. */
function descriptionOf(sent: string | null): string | null {
  return sent === null || singleLine(sent) === '' ? null : sent;
}

/**
 * How another service of the workshop WORKSHOP_ID than EXCEPT_ID, active or archived, spells the
 * category KEY; undefined when none has it. All the services of a key share one spelling, so any
 * of them gives it: the least, for a stable answer, as the categories route picks it.
 */
function spellingOf(
  db: Sqlite,
  workshopId: string,
  key: string,
  exceptId: string | undefined,
): string | undefined {
  const row = ormOf(db)
    .select({ category: services.category })
    .from(services)
    .where(
      and(
        eq(services.workshopId, workshopId),
        eq(services.categoryKey, key),
        isNotNull(services.category),
        exceptId === undefined ? undefined : ne(services.id, exceptId),
      ),
    )
    .orderBy(asc(services.category))
    .limit(1)
    .get();
  return row?.category ?? undefined;
}

/**
 * The category a save stores from SENT, the category a create or an edit gives, for the service
 * SAVED that an edit names (docs/modules/services.md, Rules → Categories). Null or a category that
 * folds to nothing is none, with the key ''. Otherwise, all the services with one key, active or
 * archived, share one spelling:
 * - a new key, which a create gives, or an edit that moves the service to another category, takes
 *   the spelling of another service that has the key;
 * - the same key keeps the spelling sent only if no other service has the key, and otherwise the
 *   one stored, so that the edit changes nothing for the category.
 * The spelling sent is kept on one line, without what shows as nothing, when no other service has
 * the key.
 */
function categoryOf(
  db: Sqlite,
  workshopId: string,
  sent: string | null,
  saved?: ServiceRow,
): Pick<Fields, 'category' | 'categoryKey'> {
  const category = sent === null ? '' : singleLine(sent);
  const categoryKey = nameKey(category);
  if (categoryKey === '') return { category: null, categoryKey: '' };
  const shared = spellingOf(db, workshopId, categoryKey, saved?.id);
  if (shared === undefined) return { category, categoryKey };
  const sameKey = saved !== undefined && saved.categoryKey === categoryKey;
  return { category: sameKey ? (saved.category ?? shared) : shared, categoryKey };
}

/**
 * Whether an active service of the workshop WORKSHOP_ID but EXCEPT_ID has the name of KEYS in the
 * category of KEYS, whatever their case and spacing (docs/modules/services.md, Uniqueness). An
 * archived service never clashes.
 */
function nameTaken(
  db: Sqlite,
  workshopId: string,
  keys: Pick<Fields, 'nameKey' | 'categoryKey'>,
  exceptId?: string,
): boolean {
  const clash = ormOf(db)
    .select({ id: services.id })
    .from(services)
    .where(
      and(
        eq(services.workshopId, workshopId),
        isNull(services.archivedAt),
        eq(services.categoryKey, keys.categoryKey),
        eq(services.nameKey, keys.nameKey),
        exceptId === undefined ? undefined : ne(services.id, exceptId),
      ),
    )
    .limit(1)
    .get();
  return clash !== undefined;
}

/** The columns of services_active_name, the unique index of an active service's name. */
const ACTIVE_NAME = [services.workshopId, services.categoryKey, services.nameKey] as const;

/**
 * Runs WRITE, which saves a service that nameTaken found no clash for. Should the unique index of
 * active names refuse it all the same, the use case refuses as nameTaken would have, rolling back,
 * rather than failing: the index is the backstop of the check.
 */
function keepingNamesUnique<T>(write: () => T): T {
  try {
    return write();
  } catch (error) {
    if (isUniqueViolation(error, ACTIVE_NAME)) refuse({ kind: 'name-taken' });
    throw error;
  }
}

/** Whether a service's name or category holds WORD, a word of a search, folded as their keys are. */
function holds(word: string) {
  // instr, not LIKE: LIKE reads % and _ in the word, and folds only ASCII.
  return or(
    sql`instr(${services.nameKey}, ${word}) > 0`,
    sql`instr(${services.categoryKey}, ${word}) > 0`,
  );
}

/**
 * A page of the services of the workshop WORKSHOP_ID, in name order (name_key, then id): the
 * active ones, or the archived ones alone; of one category, if QUERY names one; and those with
 * each word of the search in their name or in their category, not necessarily the same one for
 * every word. A category that folds to nothing is refused: the services without one show with no
 * filter.
 */
export function listServices(
  db: Sqlite,
  workshopId: string,
  query: ServiceListQuery,
): Outcome<ServicePage> {
  return outcomeOf(() => {
    const words = searchWords(query.query ?? '');
    const category = query.category === undefined ? undefined : nameKey(query.category);
    if (category === '') refuse({ kind: 'blank-category' });
    const archived = query.archived === 'true';
    // The search and the category as their keys fold them, so that a cursor fits them typed in
    // another case or spacing, and a blank search is none; and the list's name, so that no other
    // list's cursor fits.
    const filters = {
      list: 'services',
      query: words.length === 0 ? undefined : words.join(' '),
      category,
      archived,
    };
    const after = decodeCursor(query.cursor, filters);
    const limit = pageLimit(query.limit);
    const rows = ormOf(db)
      .select()
      .from(services)
      .where(
        and(
          eq(services.workshopId, workshopId),
          archived ? isNotNull(services.archivedAt) : isNull(services.archivedAt),
          category === undefined ? undefined : eq(services.categoryKey, category),
          ...words.map(holds),
          after === undefined
            ? undefined
            : sql`(${services.nameKey}, ${services.id}) > (${after.key}, ${after.id})`,
        ),
      )
      .orderBy(asc(services.nameKey), asc(services.id))
      .limit(limit + 1)
      .all();
    const page = pageOf(rows, limit, (row) => ({ key: row.nameKey, id: row.id }), filters);
    return { items: page.items.map(serviceOf), nextCursor: page.nextCursor };
  });
}

/**
 * The categories of the active services of the workshop WORKSHOP_ID: each key but '' once, with
 * its spelling, in key order. A category only archived services have is left out.
 */
export function listServiceCategories(db: Sqlite, workshopId: string): ServiceCategories {
  const rows = ormOf(db)
    .select({ category: sql<string>`min(${services.category})` })
    .from(services)
    .where(
      and(
        eq(services.workshopId, workshopId),
        isNull(services.archivedAt),
        ne(services.categoryKey, ''),
        isNotNull(services.category),
      ),
    )
    .groupBy(services.categoryKey)
    .orderBy(asc(services.categoryKey))
    .all();
  return { categories: rows.map((row) => row.category) };
}

/** The service SERVICE_ID of the workshop WORKSHOP_ID, active or archived. */
export function getService(db: Sqlite, workshopId: string, serviceId: string): Outcome<Service> {
  return outcomeOf(() =>
    serviceOf(rowOf(db, workshopId, serviceId) ?? refuse({ kind: 'not-found' })),
  );
}

/**
 * Adds a service to the price list of CALLER's workshop (spec §9.5), once per Idempotency-Key KEY
 * (create_service): a retry gets the service as it is now, since only its id is kept. The
 * category takes the spelling of the services that have it already. A name that an active service
 * of the category has saves nothing and keeps nothing for KEY, so that the same request works once
 * the clash is gone.
 */
export function createService(
  db: Sqlite,
  caller: Caller,
  key: string,
  request: CreateServiceRequest,
  now: number,
): Outcome<Service> {
  const { workshopId } = caller;
  const posting = { workshopId, key, deviceId: caller.device.id, operation: 'create_service' };
  const created = outcomeOf(() =>
    postOnce(db, { ...posting, request, now }, () => {
      const name = nameOf(request.name);
      const fields: Fields = {
        name,
        nameKey: nameKey(name),
        ...categoryOf(db, workshopId, request.category ?? null),
        description: descriptionOf(request.description ?? null),
        price: request.price,
        unit: request.unit,
      };
      if (nameTaken(db, workshopId, fields)) refuse({ kind: 'name-taken' });
      const id = newId(now);
      keepingNamesUnique(() =>
        ormOf(db)
          .insert(services)
          .values({ id, workshopId, ...fields, version: 1, createdAt: now, updatedAt: now })
          .run(),
      );
      recordAudit(db, {
        workshopId,
        at: now,
        actorId: caller.user.id,
        deviceId: caller.device.id,
        action: 'service.created',
        entityType: 'service',
        entityId: id,
        changes: changesOf(null, fields),
      });
      // Only the id: a retry gets the service as it is by then.
      return { id };
    }),
  );
  if (created.kind !== 'done') return created;
  return { kind: 'done', value: serviceNow(db, workshopId, created.value.id) };
}

/**
 * Changes the fields REQUEST sends of the active service SERVICE_ID, as of the version it read:
 * null or blank clears the category and the description, and a category keeps the spelling its
 * services share. A new name or category that gives it the name of another active service in its
 * category is refused. An edit that changes nothing, as the service would store each field it
 * sends, answers the service as it is, with no new version and no audit entry.
 */
export function updateService(
  db: Sqlite,
  caller: Caller,
  serviceId: string,
  request: UpdateServiceRequest,
  now: number,
): Outcome<Service> {
  const { workshopId } = caller;
  return outcomeOf(() => {
    const name = request.name === undefined ? undefined : nameOf(request.name);
    return transaction(db, () => {
      const row = rowOf(db, workshopId, serviceId) ?? refuse({ kind: 'not-found' });
      if (row.archivedAt !== null) refuse({ kind: 'service-archived' });
      if (row.version !== request.version) refuse({ kind: 'conflict' });
      const after: Fields = {
        name: name ?? row.name,
        nameKey: name === undefined ? row.nameKey : nameKey(name),
        ...(request.category === undefined
          ? { category: row.category, categoryKey: row.categoryKey }
          : categoryOf(db, workshopId, request.category, row)),
        description:
          request.description === undefined ? row.description : descriptionOf(request.description),
        price: request.price ?? row.price,
        unit: request.unit ?? row.unit,
      };
      const changes = changesOf(row, after);
      if (Object.keys(changes).length > 0) {
        const keysChanged = after.nameKey !== row.nameKey || after.categoryKey !== row.categoryKey;
        if (keysChanged && nameTaken(db, workshopId, after, row.id)) {
          refuse({ kind: 'name-taken' });
        }
        keepingNamesUnique(() =>
          updateVersioned(
            db,
            services,
            { workshopId, id: row.id, version: row.version },
            { ...after, updatedAt: now },
          ),
        );
        recordAudit(db, {
          workshopId,
          at: now,
          actorId: caller.user.id,
          deviceId: caller.device.id,
          action: 'service.updated',
          entityType: 'service',
          entityId: row.id,
          changes,
        });
      }
      return serviceNow(db, workshopId, row.id);
    });
  });
}

/**
 * Archives the service SERVICE_ID (ARCHIVE), or restores it, as of the version it read. An
 * archived service drops out of the list, search, the categories and the pickers, and the lines
 * made from it keep what they copied. A service in that state already is answered as it is,
 * whatever the version, so that a retry after a lost answer succeeds. A restore that would give
 * an active service's name in its category to a second one is refused.
 */
export function setServiceArchived(
  db: Sqlite,
  caller: Caller,
  serviceId: string,
  { archive, version }: { readonly archive: boolean; readonly version: number },
  now: number,
): Outcome<Service> {
  const { workshopId } = caller;
  return outcomeOf(() =>
    transaction(db, () => {
      const row = rowOf(db, workshopId, serviceId) ?? refuse({ kind: 'not-found' });
      if ((row.archivedAt !== null) !== archive) {
        if (row.version !== version) refuse({ kind: 'conflict' });
        if (!archive && nameTaken(db, workshopId, row, row.id)) refuse({ kind: 'name-taken' });
        keepingNamesUnique(() =>
          updateVersioned(
            db,
            services,
            { workshopId, id: row.id, version },
            { archivedAt: archive ? now : null, updatedAt: now },
          ),
        );
        recordAudit(db, {
          workshopId,
          at: now,
          actorId: caller.user.id,
          deviceId: caller.device.id,
          action: archive ? 'service.archived' : 'service.restored',
          entityType: 'service',
          entityId: row.id,
          // As the entries of clients and vehicles record it: the state, not the time.
          changes: { archived: [!archive, archive] },
        });
      }
      return serviceNow(db, workshopId, row.id);
    }),
  );
}
