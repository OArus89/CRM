import { existsSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { backupDatabase, integrityProblems } from './database.ts';
import { temporaryDatabase, temporaryDirectory } from './test-support.ts';

describe('openDatabase', () => {
  it('uses WAL, enforces foreign keys and waits for a lock', () => {
    const db = temporaryDatabase();

    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('synchronous', { simple: true })).toBe(1);
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
  });
});

describe('backupDatabase', () => {
  it('copies the committed rows, those still only in the WAL included, into a database of its own', async () => {
    const db = temporaryDatabase();
    db.exec('CREATE TABLE clients (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT');
    db.prepare("INSERT INTO clients VALUES ('c1', 'Ivanov')").run();
    expect(existsSync(`${db.name}-wal`)).toBe(true);
    const file = path.join(temporaryDirectory(), 'backup.db');

    await backupDatabase(db, file);

    const copy = new Database(file, { readonly: true });
    try {
      expect(copy.prepare('SELECT id, name FROM clients').all()).toEqual([
        { id: 'c1', name: 'Ivanov' },
      ]);
      expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
    } finally {
      copy.close();
    }
  });
});

describe('integrityProblems', () => {
  it('finds nothing wrong with a sound database', () => {
    const db = temporaryDatabase();
    db.exec('CREATE TABLE clients (id TEXT PRIMARY KEY) STRICT');

    expect(integrityProblems(db)).toEqual([]);
  });

  it('reports a row that refers to a missing row', () => {
    const db = temporaryDatabase();
    db.exec(`
      CREATE TABLE clients (id TEXT PRIMARY KEY) STRICT;
      CREATE TABLE vehicles (id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES clients (id)) STRICT;
    `);
    db.pragma('foreign_keys = OFF');
    db.prepare("INSERT INTO vehicles VALUES ('v1', 'nobody')").run();
    db.pragma('foreign_keys = ON');

    expect(integrityProblems(db)).toEqual(['Row 1 of vehicles refers to a missing row of clients']);
  });
});
