import type { UpdateWorkshopSettingsRequest, WorkshopSettings } from '@motoservice/contracts';
import { ormOf, recordAudit, schema, transaction, type Sqlite } from '@motoservice/db';
import { normalizeLineBreaks } from '@motoservice/domain';
import { and, eq } from 'drizzle-orm';
import type { Caller } from '../../platform/auth/caller.ts';
import { refusals, type Outcome as OutcomeOf } from '../../platform/refusals.ts';

const { workshops } = schema;

type WorkshopRow = typeof workshops.$inferSelect;

/** Why a use case of the workshop's settings refused, which its route answers as an error. */
export type Refusal = { readonly kind: 'conflict' };

/** What a use case did, or why it refused. */
export type Outcome<T> = OutcomeOf<T, Refusal>;

const workshopRefusals = refusals<Refusal>();

/** Refuses with REFUSAL, rolling back what the use case did (platform/refusals.ts). */
const refuse: (refusal: Refusal) => never = workshopRefusals.refuse;

const { outcomeOf } = workshopRefusals;

/** The workshop's settings as the API answers them. */
function settingsOf(row: WorkshopRow): WorkshopSettings {
  return { name: row.name, printDetails: row.printDetails, version: row.version };
}

/** The workshop WORKSHOP_ID, which a caller's session names, and which is never deleted. */
function rowOf(db: Sqlite, workshopId: string): WorkshopRow {
  const row = ormOf(db).select().from(workshops).where(eq(workshops.id, workshopId)).get();
  if (row === undefined) throw new Error(`The workshop ${workshopId} is not there`);
  return row;
}

/**
 * Print details as the workshop keeps them (docs/modules/work-orders.md, Data): the text SENT with
 * each line break as \n, and without the blank lines and spaces around it, which print as nothing;
 * or null for none, and for a text that holds only those. The schema does both already; this keeps
 * the use case to the rule whoever calls it, and a save that changes nothing from answering as a
 * change.
 */
function printDetailsOf(sent: string | null): string | null {
  const text = sent === null ? '' : normalizeLineBreaks(sent).trim();
  return text === '' ? null : text;
}

/** The settings of the workshop WORKSHOP_ID, for the owner's form: its name and print details. */
export function getWorkshopSettings(db: Sqlite, workshopId: string): WorkshopSettings {
  return settingsOf(rowOf(db, workshopId));
}

/**
 * Changes the print details of CALLER's workshop to those REQUEST sends, as of the version it read
 * (docs/modules/work-orders.md, decision 9): null or a blank text clears them, and leaving them
 * out keeps them. A version other than the workshop's is refused even for a save that changes
 * nothing, which otherwise answers the workshop as it is, with no new version and no audit entry.
 * A change writes `workshop.updated`, with the print details by name only: they may name a person,
 * such as a sole trader (CLAUDE.md, Audit).
 */
export function updateWorkshopSettings(
  db: Sqlite,
  caller: Caller,
  request: UpdateWorkshopSettingsRequest,
  now: number,
): Outcome<WorkshopSettings> {
  const { workshopId } = caller;
  return outcomeOf(() =>
    transaction(db, () => {
      const row = rowOf(db, workshopId);
      if (row.version !== request.version) refuse({ kind: 'conflict' });
      const printDetails =
        request.printDetails === undefined
          ? row.printDetails
          : printDetailsOf(request.printDetails);
      if (printDetails === row.printDetails) return settingsOf(row);
      // The transaction holds the write lock since it read the row, so the version can't have
      // moved; checked all the same, as updateVersioned checks it, which needs a workshop_id column
      // that the workshops table, being the workshop, lacks.
      const { changes } = ormOf(db)
        .update(workshops)
        .set({ printDetails, version: row.version + 1, updatedAt: now })
        .where(and(eq(workshops.id, workshopId), eq(workshops.version, row.version)))
        .run();
      if (changes !== 1) refuse({ kind: 'conflict' });
      recordAudit(db, {
        workshopId,
        at: now,
        actorId: caller.user.id,
        deviceId: caller.device.id,
        action: 'workshop.updated',
        entityType: 'workshop',
        entityId: workshopId,
        changes: { printDetails: [null, null] },
      });
      return settingsOf(rowOf(db, workshopId));
    }),
  );
}
