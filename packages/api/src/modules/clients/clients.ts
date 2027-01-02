import type {
  Client,
  ClientDuplicate,
  ClientDuplicatesRequest,
  ClientListQuery,
  ClientPage,
  CreateClientRequest,
  UpdateClientRequest,
} from '@motoservice/contracts';
import {
  newId,
  ormOf,
  postOnce,
  recordAudit,
  schema,
  transaction,
  updateVersioned,
  type Sqlite,
} from '@motoservice/db';
import { nameKey, phoneKey, phoneQueryKeys, searchWords, singleLine } from '@motoservice/domain';
import { and, eq, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import type { Caller } from '../../platform/auth/caller.ts';
import { decodeCursor, pageLimit, pageOf } from '../../platform/paging.ts';

const { clients } = schema;

type ClientRow = typeof clients.$inferSelect;

/** The fields of a client that a create sets and an edit may change, as they are stored. */
interface ClientFields {
  readonly type: string;
  readonly name: string;
  readonly phone: string | null;
  readonly contacts: string | null;
  readonly email: string | null;
  readonly address: string | null;
  readonly notes: string | null;
}

const FIELDS = [
  'type',
  'name',
  'phone',
  'contacts',
  'email',
  'address',
  'notes',
] as const satisfies readonly (keyof ClientFields)[];

/** The keys of a name and a phone that make two clients possible duplicates; null for none. */
interface DuplicateKeys {
  readonly nameKey: string | null;
  readonly phoneKey: string | null;
}

/**
 * How many active vehicles a client has. The subquery names the table of each column itself:
 * Drizzle leaves tables out of the column names of a select list, where both sides of each
 * comparison would then read as the vehicle's.
 */
const vehicleCount = sql<number>`(
  SELECT count(*) FROM vehicles
  WHERE vehicles.workshop_id = clients.workshop_id
    AND vehicles.client_id = clients.id
    AND vehicles.archived_at IS NULL
)`.mapWith(Number);

/** A client as the API answers it, with VEHICLE_COUNT, its active vehicles. */
function clientOf(row: ClientRow, vehicleCount: number): Client {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    phone: row.phone,
    contacts: row.contacts,
    email: row.email,
    address: row.address,
    notes: row.notes,
    vehicleCount,
    archivedAt: row.archivedAt,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function fieldsOfRow(row: ClientRow): ClientFields {
  const { type, name, phone, contacts, email, address, notes } = row;
  return { type, name, phone, contacts, email, address, notes };
}

/**
 * A text of several lines, the other contacts, the address or the notes, as the client keeps it:
 * as sent, but null for none, and for one that holds only whitespace.
 */
function textOrNull(text: string | null | undefined): string | null {
  return text === undefined || text === null || text.trim() === '' ? null : text;
}

/**
 * A one-line text, the name, phone or email, as the client keeps it: as singleLine leaves it
 * (packages/domain), without what shows as nothing; null for none, and for blank.
 */
function lineOrNull(text: string | null | undefined): string | null {
  const line = text === undefined || text === null ? '' : singleLine(text);
  return line === '' ? null : line;
}

/** Text, one @, text, as the schema checks an email (packages/contracts). */
const EMAIL = /^[^\s@]+@[^\s@]+$/;

/**
 * Why a NAME or EMAIL sent can't be kept, once singleLine has taken out what shows as nothing and
 * made control characters spaces, which the schema did not: a name left blank, or an email left
 * with a space in it. Undefined when both can, or weren't sent.
 */
function refusalOf(name: string | undefined, email: string | null | undefined): string | undefined {
  if (name === '') return 'The name shows no character';
  if (typeof email === 'string' && !EMAIL.test(email)) {
    return 'The email is not text, one @, text';
  }
  return undefined;
}

function keysOf(fields: ClientFields): {
  readonly nameKey: string;
  readonly phoneKey: string | null;
} {
  return {
    nameKey: nameKey(fields.name),
    phoneKey: fields.phone === null ? null : phoneKey(fields.phone),
  };
}

/**
 * The keys of KEYS that an edit of the client BEFORE changes, which alone its duplicate check looks
 * at (CLI-005): a name or phone whose key is the client's own, however it is written now, is none.
 */
function changedKeys(keys: DuplicateKeys, before: ClientFields): DuplicateKeys {
  const was = keysOf(before);
  return {
    nameKey: keys.nameKey === was.nameKey ? null : keys.nameKey,
    phoneKey: keys.phoneKey === was.phoneKey ? null : keys.phoneKey,
  };
}

/**
 * What the audit log records of a change from BEFORE, or from nothing, to AFTER: each field that
 * differs, `type` with its values, and the personal fields by name only, so that the log holds no
 * copy of personal data (docs/modules/clients.md, Audit). Empty when nothing differs.
 */
function changesOf(
  before: ClientFields | null,
  after: ClientFields,
): Record<string, readonly [unknown, unknown]> {
  const changes: Record<string, readonly [unknown, unknown]> = {};
  for (const field of FIELDS) {
    const was = before === null ? null : before[field];
    if (was !== after[field]) {
      changes[field] = field === 'type' ? [was, after[field]] : [null, null];
    }
  }
  return changes;
}

/**
 * The clients of WORKSHOP_ID, active or archived, with the name key or the phone key of KEYS, but
 * EXCEPT_ID; undefined when KEYS holds neither, which no client matches.
 */
function sameAs(workshopId: string, keys: DuplicateKeys, exceptId?: string): SQL | undefined {
  const same = or(
    keys.nameKey === null ? undefined : eq(clients.nameKey, keys.nameKey),
    keys.phoneKey === null ? undefined : eq(clients.phoneKey, keys.phoneKey),
  );
  if (same === undefined) return undefined;
  return and(
    eq(clients.workshopId, workshopId),
    exceptId === undefined ? undefined : ne(clients.id, exceptId),
    same,
  );
}

/** Whether another client than EXCEPT_ID is a possible duplicate by KEYS (CLI-005). */
function hasDuplicate(
  db: Sqlite,
  workshopId: string,
  keys: DuplicateKeys,
  exceptId?: string,
): boolean {
  const condition = sameAs(workshopId, keys, exceptId);
  return (
    condition !== undefined &&
    ormOf(db).select({ id: clients.id }).from(clients).where(condition).limit(1).get() !== undefined
  );
}

function rowOf(db: Sqlite, workshopId: string, clientId: string): ClientRow | undefined {
  return ormOf(db)
    .select()
    .from(clients)
    .where(and(eq(clients.workshopId, workshopId), eq(clients.id, clientId)))
    .get();
}

/** The client CLIENT_ID of WORKSHOP_ID, archived or not; undefined for none there. */
export function getClient(db: Sqlite, workshopId: string, clientId: string): Client | undefined {
  const row = ormOf(db)
    .select({ client: clients, vehicleCount })
    .from(clients)
    .where(and(eq(clients.workshopId, workshopId), eq(clients.id, clientId)))
    .get();
  return row === undefined ? undefined : clientOf(row.client, row.vehicleCount);
}

/** The client CLIENT_ID, which a use case has just found or written. */
function readClient(db: Sqlite, workshopId: string, clientId: string): Client {
  const client = getClient(db, workshopId, clientId);
  if (client === undefined) throw new Error(`The client ${clientId} is not there`);
  return client;
}

/** A word of a search with a letter in it, which names a client even in a search by phone. */
const LETTER = /\p{L}/u;

/**
 * Whether a client matches the search QUERY (CLI-002): its name holds every word of the query, or
 * its phone holds the query's digits, 8 at the start read as 7 too, and its name the words of the
 * query that have a letter. Undefined for a query of nothing but spaces, which every client
 * matches. A query of work orders, which joins the clients, finds orders by their client with it.
 */
export function clientSearch(query: string): SQL | undefined {
  const words = searchWords(query);
  if (words.length === 0) return undefined;
  const phones = phoneQueryKeys(query);
  // instr, not LIKE: the words need no escaping of % and _.
  const inName = (word: string) => sql`instr(${clients.nameKey}, ${word}) > 0`;
  return or(
    and(...words.map(inName)),
    // By phone, the words with a letter still name the client: so "Smirnova 903" finds the
    // Smirnovas whose phone holds 903, not every client whose phone does.
    phones.length === 0
      ? undefined
      : and(
          or(...phones.map((digits) => sql`instr(${clients.phoneKey}, ${digits}) > 0`)),
          ...words.filter((word) => LETTER.test(word)).map(inName),
        ),
  );
}

/**
 * A page of the clients of WORKSHOP_ID, in name order (CLI-002): the active ones, or the archived
 * ones alone, that match the query, if there is one (clientSearch).
 */
export function listClients(db: Sqlite, workshopId: string, query: ClientListQuery): ClientPage {
  const words = searchWords(query.query ?? '');
  const archived = query.archived === 'true';
  // The search as the words make it, so that a cursor fits the same search typed in another case
  // or spacing, and a blank query is none; and the list, so that no other list's cursor fits.
  const filters = {
    list: 'clients',
    query: words.length === 0 ? undefined : words.join(' '),
    archived,
  };
  const after = decodeCursor(query.cursor, filters);
  const limit = pageLimit(query.limit);
  const search = clientSearch(query.query ?? '');
  const rows = ormOf(db)
    .select({ client: clients, vehicleCount })
    .from(clients)
    .where(
      and(
        eq(clients.workshopId, workshopId),
        archived ? isNotNull(clients.archivedAt) : isNull(clients.archivedAt),
        search,
        after === undefined
          ? undefined
          : sql`(${clients.nameKey}, ${clients.id}) > (${after.key}, ${after.id})`,
      ),
    )
    .orderBy(clients.nameKey, clients.id)
    .limit(limit + 1)
    .all();
  const page = pageOf(
    rows,
    limit,
    (row) => ({ key: row.client.nameKey, id: row.client.id }),
    filters,
  );
  return {
    items: page.items.map((row) => clientOf(row.client, row.vehicleCount)),
    nextCursor: page.nextCursor,
  };
}

/**
 * The possible duplicates (CLI-005) of a name, a phone or both: the clients of WORKSHOP_ID, active
 * or archived, with the same name, whatever its case and spacing, or the same phone, however it is
 * written. A name or phone not sent, blank, or a phone without digits, matches nothing. An edit
 * names its client, which is left out, and so is a name or phone whose key is that client's own:
 * the save checks only what an edit changes.
 */
export function findDuplicates(
  db: Sqlite,
  workshopId: string,
  request: ClientDuplicatesRequest,
): ClientDuplicate[] {
  const name = request.name === undefined ? '' : nameKey(request.name);
  const sent: DuplicateKeys = {
    nameKey: name === '' ? null : name,
    phoneKey: request.phone === undefined ? null : phoneKey(request.phone),
  };
  // Another workshop's client, or none, is as unknown here as it is to the save.
  const own =
    request.exceptClientId === undefined
      ? undefined
      : rowOf(db, workshopId, request.exceptClientId);
  const condition = sameAs(
    workshopId,
    own === undefined ? sent : changedKeys(sent, own),
    request.exceptClientId,
  );
  if (condition === undefined) return [];
  return ormOf(db)
    .select({
      id: clients.id,
      name: clients.name,
      phone: clients.phone,
      archivedAt: clients.archivedAt,
    })
    .from(clients)
    .where(condition)
    .orderBy(clients.nameKey, clients.id)
    .all()
    .map((row) => ({
      id: row.id,
      name: row.name,
      phone: row.phone,
      archived: row.archivedAt !== null,
    }));
}

/** A possible duplicate found in a create's transaction, which rolls it back. */
class PossibleDuplicate extends Error {
  override readonly name = 'PossibleDuplicate';
}

export type Creation =
  | { readonly kind: 'created'; readonly client: Client }
  | { readonly kind: 'possible-duplicate' }
  | { readonly kind: 'invalid'; readonly message: string };

/**
 * Creates a client for CALLER (CLI-001), once per Idempotency-Key KEY: a retry gets the client as
 * it is now. Unless REQUEST confirms it, a possible duplicate (CLI-005) saves nothing, and stores
 * nothing for KEY either, so that the confirmed request may use it. The name, phone and email are
 * kept as one line each, without what shows as nothing.
 */
export function createClient(
  db: Sqlite,
  caller: Caller,
  key: string,
  request: CreateClientRequest,
  now: number,
): Creation {
  const { workshopId } = caller;
  const { confirmDuplicate, ...sent } = request;
  const fields: ClientFields = {
    type: sent.type,
    name: singleLine(sent.name),
    phone: lineOrNull(sent.phone),
    contacts: textOrNull(sent.contacts),
    email: lineOrNull(sent.email),
    address: textOrNull(sent.address),
    notes: textOrNull(sent.notes),
  };
  const refusal = refusalOf(fields.name, fields.email);
  if (refusal !== undefined) return { kind: 'invalid', message: refusal };
  const keys = keysOf(fields);
  try {
    const created = postOnce(
      db,
      {
        workshopId,
        key,
        deviceId: caller.device.id,
        operation: 'create_client',
        // The client as sent, but not whether a possible duplicate was confirmed. A create whose
        // answer was lost may be sent again confirmed, once the check route has found it, as a
        // duplicate of itself; it gets the client it made then.
        request: sent,
        now,
      },
      () => {
        if (confirmDuplicate !== true && hasDuplicate(db, workshopId, keys)) {
          throw new PossibleDuplicate();
        }
        const id = newId(now);
        ormOf(db)
          .insert(clients)
          .values({ id, workshopId, ...fields, ...keys, createdAt: now, updatedAt: now })
          .run();
        recordAudit(db, {
          workshopId,
          at: now,
          actorId: caller.user.id,
          deviceId: caller.device.id,
          action: 'client.created',
          entityType: 'client',
          entityId: id,
          changes: changesOf(null, fields),
        });
        // Only the id: operations keeps no copy of the client's personal data.
        return { id };
      },
    );
    return { kind: 'created', client: readClient(db, workshopId, created.id) };
  } catch (error) {
    if (error instanceof PossibleDuplicate) return { kind: 'possible-duplicate' };
    throw error;
  }
}

export type Update =
  | { readonly kind: 'updated'; readonly client: Client }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'archived' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'possible-duplicate' }
  | { readonly kind: 'invalid'; readonly message: string };

/**
 * Changes the fields REQUEST sends of the client CLIENT_ID, as of the version it read (CLI-001).
 * An archived client can't be edited: it must be restored first. A name or phone changed so that
 * it matches another client is a possible duplicate (CLI-005) unless REQUEST confirms it; a name
 * or phone left as it was, however it is written, is not checked again. An edit that changes
 * nothing answers the client as it is, with no new version and no audit entry. The name, phone and
 * email are kept as on a create.
 */
export function updateClient(
  db: Sqlite,
  caller: Caller,
  clientId: string,
  request: UpdateClientRequest,
  now: number,
): Update {
  const { workshopId } = caller;
  const name = request.name === undefined ? undefined : singleLine(request.name);
  const phone = request.phone === undefined ? undefined : lineOrNull(request.phone);
  const email = request.email === undefined ? undefined : lineOrNull(request.email);
  const refusal = refusalOf(name, email);
  if (refusal !== undefined) return { kind: 'invalid', message: refusal };
  return transaction(db, (): Update => {
    const row = rowOf(db, workshopId, clientId);
    if (row === undefined) return { kind: 'not-found' };
    if (row.archivedAt !== null) return { kind: 'archived' };
    if (row.version !== request.version) return { kind: 'conflict' };
    const before = fieldsOfRow(row);
    const kept = (sent: string | null | undefined, current: string | null) =>
      sent === undefined ? current : textOrNull(sent);
    const after: ClientFields = {
      type: request.type ?? before.type,
      name: name ?? before.name,
      phone: phone === undefined ? before.phone : phone,
      contacts: kept(request.contacts, before.contacts),
      email: email === undefined ? before.email : email,
      address: kept(request.address, before.address),
      notes: kept(request.notes, before.notes),
    };
    const changes = changesOf(before, after);
    if (Object.keys(changes).length === 0) {
      return { kind: 'updated', client: readClient(db, workshopId, clientId) };
    }
    const keys = keysOf(after);
    if (
      request.confirmDuplicate !== true &&
      hasDuplicate(db, workshopId, changedKeys(keys, before), clientId)
    ) {
      return { kind: 'possible-duplicate' };
    }
    updateVersioned(
      db,
      clients,
      { workshopId, id: clientId, version: row.version },
      { ...after, ...keys, updatedAt: now },
    );
    recordAudit(db, {
      workshopId,
      at: now,
      actorId: caller.user.id,
      deviceId: caller.device.id,
      action: 'client.updated',
      entityType: 'client',
      entityId: clientId,
      changes,
    });
    return { kind: 'updated', client: readClient(db, workshopId, clientId) };
  });
}

export type Archiving =
  | { readonly kind: 'done'; readonly client: Client }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'conflict' };

/**
 * Archives the client CLIENT_ID, as of the version it read (CLI-001, spec §15 case 6): it drops out
 * of the list and search, and its vehicles and history stay as they are. A client archived already
 * is answered as it is, whatever the version, so that a retry after a lost answer succeeds.
 */
export function archiveClient(
  db: Sqlite,
  caller: Caller,
  clientId: string,
  version: number,
  now: number,
): Archiving {
  return setArchived(db, caller, clientId, version, true, now);
}

/**
 * Restores the client CLIENT_ID from the archive, as of the version it read. An active client is
 * answered as it is, whatever the version.
 */
export function restoreClient(
  db: Sqlite,
  caller: Caller,
  clientId: string,
  version: number,
  now: number,
): Archiving {
  return setArchived(db, caller, clientId, version, false, now);
}

function setArchived(
  db: Sqlite,
  caller: Caller,
  clientId: string,
  version: number,
  archive: boolean,
  now: number,
): Archiving {
  const { workshopId } = caller;
  return transaction(db, (): Archiving => {
    const row = rowOf(db, workshopId, clientId);
    if (row === undefined) return { kind: 'not-found' };
    const archived = row.archivedAt !== null;
    if (archived !== archive) {
      if (row.version !== version) return { kind: 'conflict' };
      updateVersioned(
        db,
        clients,
        { workshopId, id: clientId, version },
        { archivedAt: archive ? now : null, updatedAt: now },
      );
      recordAudit(db, {
        workshopId,
        at: now,
        actorId: caller.user.id,
        deviceId: caller.device.id,
        action: archive ? 'client.archived' : 'client.restored',
        entityType: 'client',
        entityId: clientId,
        changes: { archived: [archived, archive] },
      });
    }
    return { kind: 'done', client: readClient(db, workshopId, clientId) };
  });
}
