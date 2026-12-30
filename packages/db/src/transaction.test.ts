import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import type { Sqlite } from './database.ts';
import { transaction } from './transaction.ts';
import { temporaryDatabase } from './test-support.ts';

function clientsTable(): Sqlite {
  const db = temporaryDatabase();
  db.exec('CREATE TABLE clients (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT');
  return db;
}

function count(db: Sqlite): unknown {
  return (db.prepare('SELECT count(*) AS n FROM clients').get() as { n: number }).n;
}

describe('transaction', () => {
  it('commits when the work returns, and gives back what it returned', () => {
    const db = clientsTable();

    const result = transaction(
      db,
      () => db.prepare("INSERT INTO clients VALUES ('c1', 'Ivanov')").run().changes,
    );

    expect(result).toBe(1);
    expect(count(db)).toBe(1);
  });

  it('rolls everything back when the work throws', () => {
    const db = clientsTable();

    expect(() =>
      transaction(db, () => {
        db.prepare("INSERT INTO clients VALUES ('c1', 'Ivanov')").run();
        throw new Error('the posting failed');
      }),
    ).toThrow('the posting failed');

    expect(count(db)).toBe(0);
    expect(db.inTransaction).toBe(false);
  });

  it('refuses work that awaits, and rolls back what it did before', () => {
    const db = clientsTable();

    expect(() =>
      // @ts-expect-error The type refuses an async function too.
      transaction(db, async () => {
        db.prepare("INSERT INTO clients VALUES ('c1', 'Ivanov')").run();
        await Promise.resolve();
      }),
    ).toThrow(/must not await/);

    expect(count(db)).toBe(0);
  });

  it('leaves no failure of refused work unhandled, which would stop the process', async () => {
    const db = clientsTable();

    expect(() =>
      // @ts-expect-error The type refuses an async function too.
      transaction(db, async () => {
        db.prepare("INSERT INTO clients VALUES ('c1', 'Ivanov')").run();
        await Promise.resolve();
        throw new Error('the posting failed');
      }),
    ).toThrow(/must not await/);
    // Vitest fails the run on an unhandled rejection, which surfaces by the next macrotask.
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(count(db)).toBe(0);
  });

  it('takes the write lock when it starts, before its first write', () => {
    const db = clientsTable();
    const other = new Database(db.name, { timeout: 0 });
    try {
      transaction(db, () => {
        db.prepare('SELECT count(*) FROM clients').get();
        expect(() => other.prepare("INSERT INTO clients VALUES ('c2', 'Petrov')").run()).toThrow(
          /locked/,
        );
      });
    } finally {
      other.close();
    }
  });
});
