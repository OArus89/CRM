import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import * as schema from './schema.ts';
import { migratedDatabase } from './test-support.ts';
import { transaction } from './transaction.ts';

const TABLES: readonly SQLiteTable[] = Object.values(schema);

describe('the committed migrations', () => {
  it('make every table STRICT, so that SQLite never stores a value of another type', () => {
    const { db } = migratedDatabase();
    const tables = db
      .prepare(
        "SELECT name, strict FROM pragma_table_list WHERE schema = 'main' AND type = 'table'",
      )
      .all() as { name: string; strict: number }[];

    const loose = tables.filter((table) => !table.name.startsWith('sqlite_') && table.strict !== 1);

    expect(loose).toEqual([]);
    expect(() =>
      db.prepare("UPDATE workshops SET version = 1.5 WHERE name = 'Test workshop'").run(),
    ).toThrow(/cannot store REAL value in INTEGER column/);
  });

  it('create the tables of the schema, column for column', () => {
    const { db } = migratedDatabase();

    for (const table of TABLES) {
      const config = getTableConfig(table);
      const columns = db
        .prepare(`SELECT name, type, "notnull" FROM pragma_table_info(?)`)
        .all(config.name) as { name: string; type: string; notnull: number }[];
      expect(
        columns.map(({ name, type, notnull }) => [name, type.toLowerCase(), notnull === 1]),
        config.name,
      ).toEqual(config.columns.map((column) => [column.name, column.getSQLType(), column.notNull]));
    }
  });

  it('refuse a currency that is not an ISO 4217 code', () => {
    const { db } = migratedDatabase();

    expect(() => db.prepare("UPDATE workshops SET currency = 'rub'").run()).toThrow(
      /CHECK constraint failed: workshops_currency/,
    );
  });

  it('keep audit_log append-only: its entries are never changed or removed', () => {
    const { db, workshopId } = migratedDatabase();
    transaction(db, () => {
      db.prepare(
        "INSERT INTO audit_log (id, workshop_id, at, action, entity_type, entity_id) VALUES ('a1', ?, 1, 'workshop.created', 'workshop', ?)",
      ).run(workshopId, workshopId);
    });

    expect(() => db.prepare("UPDATE audit_log SET action = 'forged'").run()).toThrow(
      'audit_log is append-only: its entries are never changed',
    );
    expect(() => db.prepare('DELETE FROM audit_log').run()).toThrow(
      'audit_log is append-only: its entries are never removed',
    );
    expect(db.prepare('SELECT action FROM audit_log').all()).toEqual([
      { action: 'workshop.created' },
    ]);
  });
});

describe('clients, vehicles and readings', () => {
  /** A database with a client, a vehicle and a user in the test workshop, and another workshop. */
  function withVehicle() {
    const { db, workshopId } = migratedDatabase();
    const other = '0194b3a0-0000-7000-8000-000000000002';
    db.prepare(
      "INSERT INTO workshops (id, name, timezone, currency, created_at, updated_at) VALUES (?, 'Other workshop', 'Europe/Moscow', 'RUB', 0, 0)",
    ).run(other);
    for (const [id, workshop] of [
      ['c1', workshopId],
      ['c2', other],
    ]) {
      db.prepare(
        "INSERT INTO clients (id, workshop_id, type, name, name_key, created_at, updated_at) VALUES (?, ?, 'individual', 'Test client', 'test client', 0, 0)",
      ).run(id, workshop);
    }
    db.prepare(
      "INSERT INTO vehicles (id, workshop_id, client_id, category, make, title_key, created_at, updated_at) VALUES ('v1', ?, 'c1', 'motorcycle', 'Honda', 'honda', 0, 0)",
    ).run(workshopId);
    db.prepare(
      "INSERT INTO users (id, workshop_id, login, display_name, password_hash, created_at, updated_at) VALUES ('u1', ?, 'owner', 'Owner', 'x', 0, 0)",
    ).run(workshopId);
    const addReading = (id: string, type: string, unit: string, takenOn = '2026-12-01') =>
      db
        .prepare(
          "INSERT INTO vehicle_readings (id, workshop_id, vehicle_id, type, value, unit, taken_on, source_type, author_id, created_at) VALUES (?, ?, 'v1', ?, 100, ?, ?, 'manual', 'u1', 0)",
        )
        .run(id, workshopId, type, unit, takenOn);
    return { db, workshopId, other, addReading };
  }

  it("refuse a vehicle that names another workshop's client", () => {
    const { db, workshopId } = withVehicle();

    expect(() =>
      db
        .prepare(
          "INSERT INTO vehicles (id, workshop_id, client_id, category, title_key, created_at, updated_at) VALUES ('v2', ?, 'c2', 'motorcycle', '', 0, 0)",
        )
        .run(workshopId),
    ).toThrow(/FOREIGN KEY constraint failed/);
  });

  it("refuse a client type and a mileage unit they don't know", () => {
    const { db } = withVehicle();

    expect(() => db.prepare("UPDATE clients SET type = 'robot'").run()).toThrow(
      /CHECK constraint failed: clients_type/,
    );
    expect(() => db.prepare("UPDATE vehicles SET mileage_unit = 'versta'").run()).toThrow(
      /CHECK constraint failed: vehicles_mileage_unit/,
    );
  });

  it("take a category they don't know, so that a release can add one without a rebuild", () => {
    const { db } = withVehicle();

    db.prepare("UPDATE vehicles SET category = 'jet_ski'").run();

    expect(db.prepare('SELECT category FROM vehicles').get()).toEqual({ category: 'jet_ski' });
  });

  it("keep a reading's unit to its type, and its date to YYYY-MM-DD", () => {
    const { addReading } = withVehicle();

    addReading('r1', 'mileage', 'km');
    addReading('r2', 'mileage', 'mi');
    addReading('r3', 'engine_hours', 'h');
    expect(() => addReading('r4', 'mileage', 'h')).toThrow(
      /CHECK constraint failed: vehicle_readings_unit/,
    );
    expect(() => addReading('r5', 'engine_hours', 'km')).toThrow(
      /CHECK constraint failed: vehicle_readings_unit/,
    );
    expect(() => addReading('r6', 'mileage', 'km', '01.12.2026')).toThrow(
      /CHECK constraint failed: vehicle_readings_taken_on/,
    );
  });

  it('keep vehicle_readings append-only: a reading is never changed or removed', () => {
    const { db, addReading } = withVehicle();
    addReading('r1', 'mileage', 'km');

    expect(() => db.prepare('UPDATE vehicle_readings SET value = 1').run()).toThrow(
      'vehicle_readings is append-only: readings are never changed',
    );
    expect(() => db.prepare('DELETE FROM vehicle_readings').run()).toThrow(
      'vehicle_readings is append-only: readings are never removed',
    );
    expect(db.prepare('SELECT value FROM vehicle_readings').all()).toEqual([{ value: 100 }]);
  });
});

describe('services', () => {
  /** A database with a way to add a service to the test workshop, or to another one. */
  function withServices() {
    const { db, workshopId } = migratedDatabase();
    const other = '0194b3a0-0000-7000-8000-000000000002';
    db.prepare(
      "INSERT INTO workshops (id, name, timezone, currency, created_at, updated_at) VALUES (?, 'Other workshop', 'Europe/Moscow', 'RUB', 0, 0)",
    ).run(other);
    let count = 0;
    const addService = (
      service: { categoryKey?: string; archivedAt?: number; workshop?: string } = {},
    ) => {
      count += 1;
      const id = `s${count}`;
      db.prepare(
        "INSERT INTO services (id, workshop_id, name, name_key, category, category_key, price, unit, archived_at, created_at, updated_at) VALUES (?, ?, 'Oil change', 'oil change', ?, ?, 150000, 'service', ?, 0, 0)",
      ).run(
        id,
        service.workshop ?? workshopId,
        // The key spelled as it is: a category comes with its key.
        service.categoryKey ?? null,
        service.categoryKey ?? '',
        service.archivedAt ?? null,
      );
      return id;
    };
    return { db, workshopId, other, addService };
  }

  it('refuse a blank name and a negative price, and take a price of 0', () => {
    const { db, addService } = withServices();
    addService();

    expect(() => db.prepare("UPDATE services SET name = ''").run()).toThrow(
      /CHECK constraint failed: services_name/,
    );
    expect(() => db.prepare('UPDATE services SET price = -1').run()).toThrow(
      /CHECK constraint failed: services_price/,
    );
    db.prepare('UPDATE services SET price = 0').run();
    expect(db.prepare('SELECT price FROM services').get()).toEqual({ price: 0 });
  });

  it("take a unit they don't know, so that a release can add one without a rebuild", () => {
    const { db, addService } = withServices();
    addService();

    db.prepare("UPDATE services SET unit = 'litre'").run();

    expect(db.prepare('SELECT unit FROM services').get()).toEqual({ unit: 'litre' });
  });

  it("give a service without a category the key ''", () => {
    const { db, workshopId } = withServices();

    db.prepare(
      "INSERT INTO services (id, workshop_id, name, name_key, price, unit, created_at, updated_at) VALUES ('s1', ?, 'Diagnostics', 'diagnostics', 0, 'service', 0, 0)",
    ).run(workshopId);

    expect(db.prepare('SELECT category, category_key FROM services').get()).toEqual({
      category: null,
      category_key: '',
    });
  });

  it("tie a category to its key: none to '', and never a category of ''", () => {
    const { db, addService } = withServices();
    addService({ categoryKey: 'maintenance' });

    for (const change of [
      'category = NULL',
      "category_key = ''",
      "category = '', category_key = ''",
    ]) {
      expect(() => db.prepare(`UPDATE services SET ${change}`).run()).toThrow(
        /CHECK constraint failed: services_category/,
      );
    }
    db.prepare("UPDATE services SET category = NULL, category_key = ''").run();
    expect(db.prepare('SELECT category, category_key FROM services').get()).toEqual({
      category: null,
      category_key: '',
    });
  });

  it('keep two active services of a workshop from sharing a name in a category', () => {
    const { addService, other } = withServices();
    addService({ categoryKey: 'maintenance' });

    expect(() => addService({ categoryKey: 'maintenance' })).toThrow(
      'UNIQUE constraint failed: services.workshop_id, services.category_key, services.name_key',
    );
    // The same name in another category, in none, and in another workshop.
    addService({ categoryKey: 'scooters' });
    addService();
    addService({ categoryKey: 'maintenance', workshop: other });
  });

  it('never count an archived service in a clash, until it is restored', () => {
    const { db, addService } = withServices();
    const archived = addService({ categoryKey: 'maintenance', archivedAt: 1 });
    addService({ categoryKey: 'maintenance', archivedAt: 2 });
    addService({ categoryKey: 'maintenance' });

    expect(() =>
      db.prepare('UPDATE services SET archived_at = NULL WHERE id = ?').run(archived),
    ).toThrow(/UNIQUE constraint failed/);
  });

  it("can be named by a composite foreign key, which refuses another workshop's service", () => {
    const { db, workshopId, other, addService } = withServices();
    const serviceId = addService();
    // As a work order line will name its service.
    db.exec(
      'CREATE TABLE lines (workshop_id TEXT NOT NULL, service_id TEXT NOT NULL, FOREIGN KEY (workshop_id, service_id) REFERENCES services (workshop_id, id)) STRICT',
    );

    db.prepare('INSERT INTO lines VALUES (?, ?)').run(workshopId, serviceId);
    expect(() => db.prepare('INSERT INTO lines VALUES (?, ?)').run(other, serviceId)).toThrow(
      /FOREIGN KEY constraint failed/,
    );
  });
});
