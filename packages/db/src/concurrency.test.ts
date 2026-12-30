import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import { ConflictError, NotFoundError, updateVersioned } from './concurrency.ts';
import type { Sqlite } from './database.ts';
import { migratedDatabase } from './test-support.ts';
import { transaction } from './transaction.ts';

/** A table of mutable business rows, as the modules will have, made for these tests only. */
const notes = sqliteTable('notes', {
  workshopId: text('workshop_id').notNull(),
  id: text('id').primaryKey(),
  version: integer('version').notNull(),
  body: text('body').notNull(),
});

function withNote(): { db: Sqlite; workshopId: string } {
  const { db, workshopId } = migratedDatabase();
  db.exec(
    'CREATE TABLE notes (workshop_id TEXT NOT NULL REFERENCES workshops (id), id TEXT PRIMARY KEY, version INTEGER NOT NULL, body TEXT NOT NULL) STRICT',
  );
  db.prepare("INSERT INTO notes VALUES (?, 'n1', 1, 'first')").run(workshopId);
  return { db, workshopId };
}

const note = (db: Sqlite) => db.prepare("SELECT version, body FROM notes WHERE id = 'n1'").get();

describe('updateVersioned', () => {
  it('updates a row still at the version read, and returns the next version', () => {
    const { db, workshopId } = withNote();

    const version = transaction(db, () =>
      updateVersioned(db, notes, { workshopId, id: 'n1', version: 1 }, { body: 'second' }),
    );

    expect(version).toBe(2);
    expect(note(db)).toEqual({ version: 2, body: 'second' });
  });

  it('refuses an update that read an older version, and changes nothing', () => {
    const { db, workshopId } = withNote();
    updateVersioned(db, notes, { workshopId, id: 'n1', version: 1 }, { body: 'theirs' });

    expect(() =>
      updateVersioned(db, notes, { workshopId, id: 'n1', version: 1 }, { body: 'mine' }),
    ).toThrow(ConflictError);
    expect(note(db)).toEqual({ version: 2, body: 'theirs' });
  });

  it("finds no row that isn't there, or is another workshop's", () => {
    const { db, workshopId } = withNote();

    expect(() =>
      updateVersioned(db, notes, { workshopId, id: 'n2', version: 1 }, { body: 'mine' }),
    ).toThrow(NotFoundError);
    expect(() =>
      updateVersioned(
        db,
        notes,
        { workshopId: '0194b3a0-0000-7000-8000-000000000002', id: 'n1', version: 1 },
        { body: 'mine' },
      ),
    ).toThrow(NotFoundError);
    expect(note(db)).toEqual({ version: 1, body: 'first' });
  });
});
