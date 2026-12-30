// Temporary directories and databases for this package's tests, removed after each test.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import { openDatabase, type Sqlite } from './database.ts';

const directories: string[] = [];
const databases: Sqlite[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export function temporaryDirectory(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'motoservice-db-'));
  directories.push(dir);
  return dir;
}

/** A new database file in a temporary directory, open, and closed after the test. */
export function temporaryDatabase(
  file = path.join(temporaryDirectory(), 'motoservice.db'),
): Sqlite {
  const db = openDatabase(file);
  databases.push(db);
  return db;
}

/** A migrations folder as drizzle-kit writes it: the journal, and one SQL file per migration. */
export function migrationsFolder(sqlByTag: Readonly<Record<string, string>>): string {
  const dir = temporaryDirectory();
  mkdirSync(path.join(dir, 'meta'));
  const entries = Object.keys(sqlByTag).map((tag, idx) => ({
    idx,
    version: '6',
    when: 1_798_000_000_000 + idx,
    tag,
    breakpoints: true,
  }));
  writeFileSync(
    path.join(dir, 'meta', '_journal.json'),
    JSON.stringify({ version: '7', dialect: 'sqlite', entries }),
  );
  for (const [tag, sql] of Object.entries(sqlByTag))
    writeFileSync(path.join(dir, `${tag}.sql`), sql);
  return dir;
}
