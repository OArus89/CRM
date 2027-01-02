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

  it('create the triggers that keep documents as they were, and no others', () => {
    const { db } = migratedDatabase();

    // A migration that rebuilds a table drops its triggers: this list notices
    // (docs/modules/work-orders.md, Data).
    expect(
      db
        .prepare("SELECT name, tbl_name FROM sqlite_schema WHERE type = 'trigger' ORDER BY name")
        .all(),
    ).toEqual(
      [
        ['audit_log_no_delete', 'audit_log'],
        ['audit_log_no_update', 'audit_log'],
        ['vehicle_readings_no_delete', 'vehicle_readings'],
        ['vehicle_readings_no_update', 'vehicle_readings'],
        ['work_order_approvals_no_delete', 'work_order_approvals'],
        ['work_order_approvals_no_insert_when_final', 'work_order_approvals'],
        ['work_order_approvals_no_update', 'work_order_approvals'],
        ['work_order_assignments_no_delete_when_final', 'work_order_assignments'],
        ['work_order_assignments_no_insert_when_final', 'work_order_assignments'],
        ['work_order_assignments_no_update_when_final', 'work_order_assignments'],
        ['work_order_comments_no_delete', 'work_order_comments'],
        ['work_order_comments_no_update', 'work_order_comments'],
        ['work_order_items_no_delete_when_final', 'work_order_items'],
        ['work_order_items_no_insert_when_final', 'work_order_items'],
        ['work_order_items_no_update_when_final', 'work_order_items'],
        ['work_order_status_history_no_delete', 'work_order_status_history'],
        ['work_order_status_history_no_update', 'work_order_status_history'],
        ['work_orders_no_delete', 'work_orders'],
        ['work_orders_no_update_when_final', 'work_orders'],
      ].map(([name, table]) => ({ name, tbl_name: table })),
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

  it('refuse INSERT OR REPLACE over an audit entry, since the row it deletes fires the DELETE trigger', () => {
    const { db, workshopId } = migratedDatabase();
    const write = db.prepare(
      "INSERT OR REPLACE INTO audit_log (id, workshop_id, at, action, entity_type, entity_id) VALUES ('a1', ?, 1, ?, 'workshop', ?)",
    );
    write.run(workshopId, 'workshop.created', workshopId);

    // Only with recursive_triggers on, which openDatabase sets: else the entry is rewritten.
    expect(() => write.run(workshopId, 'forged', workshopId)).toThrow(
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
    // INSERT OR REPLACE deletes the reading it replaces, which the DELETE trigger refuses.
    expect(() =>
      db
        .prepare(
          'INSERT OR REPLACE INTO vehicle_readings (id, workshop_id, vehicle_id, type, value, unit, taken_on, source_type, author_id, created_at) SELECT id, workshop_id, vehicle_id, type, 1, unit, taken_on, source_type, author_id, created_at FROM vehicle_readings',
        )
        .run(),
    ).toThrow('vehicle_readings is append-only: readings are never removed');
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

describe('work orders', () => {
  type Row = Readonly<Record<string, string | number | null>>;

  /**
   * A database with a client, their vehicle, a user and a service in the test workshop, and the
   * same in another workshop; with ways to add a work order, its lines and the rest, each with
   * columns to override.
   */
  function withWorkOrders() {
    const { db, workshopId } = migratedDatabase();
    const other = '0194b3a0-0000-7000-8000-000000000002';
    const write = (verb: string, table: string, row: Row) => {
      const columns = Object.keys(row);
      db.prepare(
        `${verb} INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      ).run(...Object.values(row));
    };
    const insert = (table: string, row: Row) => write('INSERT', table, row);
    /** INSERT OR REPLACE, which deletes the row it replaces, if any, before it inserts. */
    const replace = (table: string, row: Row) => write('INSERT OR REPLACE', table, row);
    insert('workshops', {
      id: other,
      name: 'Other workshop',
      timezone: 'Europe/Moscow',
      currency: 'RUB',
      created_at: 0,
      updated_at: 0,
    });
    for (const [n, workshop] of [
      [1, workshopId],
      [2, other],
    ] as const) {
      insert('clients', {
        id: `c${n}`,
        workshop_id: workshop,
        type: 'individual',
        name: 'Test client',
        name_key: 'test client',
        created_at: 0,
        updated_at: 0,
      });
      insert('vehicles', {
        id: `v${n}`,
        workshop_id: workshop,
        client_id: `c${n}`,
        category: 'motorcycle',
        make: 'Honda',
        title_key: 'honda',
        created_at: 0,
        updated_at: 0,
      });
      insert('users', {
        id: `u${n}`,
        workshop_id: workshop,
        login: 'owner',
        display_name: 'Owner',
        password_hash: 'x',
        created_at: 0,
        updated_at: 0,
      });
      insert('services', {
        id: `s${n}`,
        workshop_id: workshop,
        name: 'Oil change',
        name_key: 'oil change',
        price: 150_000,
        unit: 'service',
        created_at: 0,
        updated_at: 0,
      });
    }
    const addOrder = (row: Row = {}) =>
      insert('work_orders', {
        id: 'w1',
        workshop_id: workshopId,
        number: 1,
        type: 'repair',
        status: 'accepted',
        client_id: 'c1',
        vehicle_id: 'v1',
        total: 0,
        currency: 'RUB',
        accepted_at: 1,
        created_by: 'u1',
        created_at: 0,
        updated_at: 0,
        ...row,
      });
    const addItem = (row: Row = {}) =>
      insert('work_order_items', {
        id: 'i1',
        workshop_id: workshopId,
        work_order_id: 'w1',
        kind: 'labor',
        service_id: 's1',
        name: 'Oil change',
        unit: 'service',
        quantity: 1000,
        price: 150_000,
        amount: 150_000,
        created_at: 0,
        updated_at: 0,
        ...row,
      });
    const addAssignment = (row: Row = {}) =>
      insert('work_order_assignments', {
        workshop_id: workshopId,
        work_order_id: 'w1',
        user_id: 'u1',
        type: 'responsible',
        assigned_by: 'u1',
        assigned_at: 0,
        ...row,
      });
    const addHistory = (row: Row = {}) =>
      insert('work_order_status_history', {
        id: 'h1',
        workshop_id: workshopId,
        work_order_id: 'w1',
        old_status: null,
        new_status: 'accepted',
        author_id: 'u1',
        created_at: 0,
        ...row,
      });
    const addApproval = (row: Row = {}) =>
      insert('work_order_approvals', {
        id: 'a1',
        workshop_id: workshopId,
        work_order_id: 'w1',
        estimate_version: 1,
        amount: 150_000,
        items: '[]',
        decision: 'approved',
        method: 'phone',
        recorded_by: 'u1',
        created_at: 0,
        ...row,
      });
    const addComment = (row: Row = {}) =>
      insert('work_order_comments', {
        id: 'm1',
        workshop_id: workshopId,
        work_order_id: 'w1',
        author_id: 'u1',
        text: 'Called the client',
        created_at: 0,
        ...row,
      });
    const update = (table: string, set: string) => db.prepare(`UPDATE ${table} SET ${set}`).run();
    return {
      db,
      workshopId,
      other,
      insert,
      replace,
      update,
      addOrder,
      addItem,
      addAssignment,
      addHistory,
      addApproval,
      addComment,
    };
  }

  /** The ways an order ends, as closing and cancelling write them: in one UPDATE. */
  const FINAL = {
    closed: "status = 'closed', closed_at = 2",
    cancelled: "status = 'cancelled', cancelled_at = 2",
  } as const;

  describe('work_orders', () => {
    it("refuse a status they don't know and a number below 1, and take a type they don't know", () => {
      const { update, addOrder } = withWorkOrders();
      addOrder();

      expect(() => update('work_orders', "status = 'paused'")).toThrow(
        /CHECK constraint failed: work_orders_status/,
      );
      expect(() => update('work_orders', 'number = 0')).toThrow(
        /CHECK constraint failed: work_orders_number/,
      );
      // A release can add a type without a rebuild.
      update('work_orders', "type = 'painting'");
    });

    it('give each order its own number in its workshop, which another workshop may use too', () => {
      const { other, addOrder } = withWorkOrders();
      addOrder();

      expect(() => addOrder({ id: 'w2' })).toThrow(
        'UNIQUE constraint failed: work_orders.workshop_id, work_orders.number',
      );
      addOrder({ id: 'w2', number: 2 });
      addOrder({
        id: 'w3',
        workshop_id: other,
        client_id: 'c2',
        vehicle_id: 'v2',
        created_by: 'u2',
      });
    });

    it("refuse another workshop's client, vehicle or author", () => {
      const { addOrder } = withWorkOrders();

      for (const column of ['client_id', 'vehicle_id', 'created_by'] as const) {
        const theirs = { client_id: 'c2', vehicle_id: 'v2', created_by: 'u2' }[column];
        expect(() => addOrder({ [column]: theirs }), column).toThrow(
          /FOREIGN KEY constraint failed/,
        );
      }
    });

    it('hold held_from exactly while on hold, and then only a status an order may be held from', () => {
      const { update, addOrder } = withWorkOrders();
      addOrder();

      for (const set of [
        "status = 'on_hold'",
        "status = 'on_hold', held_from = 'closed'",
        "status = 'on_hold', held_from = 'on_hold'",
        "held_from = 'accepted'",
      ]) {
        expect(() => update('work_orders', set), set).toThrow(
          /CHECK constraint failed: work_orders_held_from/,
        );
      }
      update('work_orders', "status = 'on_hold', held_from = 'accepted'");
      update('work_orders', "held_from = 'ready'");
      update('work_orders', "status = 'in_progress', held_from = NULL");
    });

    it('set accepted_at from intake on, and keep it, or none, when an order is cancelled', () => {
      const { update, addOrder } = withWorkOrders();

      expect(() => addOrder({ status: 'draft' })).toThrow(
        /CHECK constraint failed: work_orders_accepted_at/,
      );
      expect(() => addOrder({ accepted_at: null })).toThrow(
        /CHECK constraint failed: work_orders_accepted_at/,
      );
      addOrder({ status: 'draft', accepted_at: null });
      // A draft cancelled, and an order cancelled after its intake.
      addOrder({ id: 'w2', number: 2, status: 'cancelled', accepted_at: null, cancelled_at: 2 });
      addOrder({ id: 'w3', number: 3, status: 'cancelled', cancelled_at: 2 });
      // The intake of the draft.
      update('work_orders', "status = 'accepted', accepted_at = 1 WHERE id = 'w1'");
    });

    it('set closed_at exactly while closed, and cancelled_at exactly while cancelled', () => {
      const { addOrder } = withWorkOrders();

      expect(() => addOrder({ status: 'closed' })).toThrow(
        /CHECK constraint failed: work_orders_closed_at/,
      );
      expect(() => addOrder({ closed_at: 2 })).toThrow(
        /CHECK constraint failed: work_orders_closed_at/,
      );
      expect(() => addOrder({ status: 'cancelled' })).toThrow(
        /CHECK constraint failed: work_orders_cancelled_at/,
      );
      expect(() => addOrder({ cancelled_at: 2 })).toThrow(
        /CHECK constraint failed: work_orders_cancelled_at/,
      );
      addOrder({ status: 'closed', closed_at: 2 });
    });

    it('keep the due date to YYYY-MM-DD, the total to 0 or more, and the currency to a code', () => {
      const { update, addOrder } = withWorkOrders();
      addOrder({ due_on: '2027-01-15' });

      expect(() => update('work_orders', "due_on = '15.01.2027'")).toThrow(
        /CHECK constraint failed: work_orders_due_on/,
      );
      expect(() => update('work_orders', 'total = -1')).toThrow(
        /CHECK constraint failed: work_orders_total/,
      );
      expect(() => update('work_orders', "currency = 'rub'")).toThrow(
        /CHECK constraint failed: work_orders_currency/,
      );
      update('work_orders', 'due_on = NULL');
    });

    it('never delete an order, and never change one once it is closed or cancelled (decision 7)', () => {
      const { db, addOrder } = withWorkOrders();
      addOrder({ status: 'draft', accepted_at: null });
      expect(() => db.prepare('DELETE FROM work_orders').run()).toThrow(
        'work_orders are never deleted: an order no longer wanted is cancelled',
      );

      for (const [status, set] of Object.entries(FINAL)) {
        const id = `order-${status}`;
        addOrder({ id, number: status === 'closed' ? 2 : 3, status: 'ready' });
        // Closing and cancelling write the row in one UPDATE, which passes: the trigger tests
        // the status the order had.
        db.prepare(`UPDATE work_orders SET ${set}, version = 2 WHERE id = ?`).run(id);

        expect(() =>
          db.prepare("UPDATE work_orders SET complaint = 'changed' WHERE id = ?").run(id),
        ).toThrow('a closed or cancelled work order never changes');
        expect(() =>
          db
            .prepare(
              "UPDATE work_orders SET status = 'ready', closed_at = NULL, cancelled_at = NULL WHERE id = ?",
            )
            .run(id),
        ).toThrow('a closed or cancelled work order never changes');
        expect(() => db.prepare('DELETE FROM work_orders WHERE id = ?').run(id)).toThrow(
          'work_orders are never deleted',
        );
      }
      // An open order still changes.
      db.prepare("UPDATE work_orders SET complaint = 'noise' WHERE id = 'w1'").run();
      expect(db.prepare('SELECT id, status FROM work_orders ORDER BY number').all()).toEqual([
        { id: 'w1', status: 'draft' },
        { id: 'order-closed', status: 'closed' },
        { id: 'order-cancelled', status: 'cancelled' },
      ]);
    });
  });

  describe('work_order_items', () => {
    it("refuse a kind they don't know, and take a unit they don't know", () => {
      const { update, addOrder, addItem } = withWorkOrders();
      addOrder();
      addItem();

      expect(() => update('work_order_items', "kind = 'part'")).toThrow(
        /CHECK constraint failed: work_order_items_kind/,
      );
      // A release can add a unit without a rebuild.
      update('work_order_items', "unit = 'meter'");
    });

    it('take a service and a performer on labor only, and never a blank name', () => {
      const { addOrder, addItem } = withWorkOrders();
      addOrder();

      expect(() => addItem({ kind: 'material' })).toThrow(
        /CHECK constraint failed: work_order_items_service/,
      );
      expect(() => addItem({ kind: 'material', service_id: null, performer_id: 'u1' })).toThrow(
        /CHECK constraint failed: work_order_items_performer/,
      );
      expect(() => addItem({ name: '' })).toThrow(/CHECK constraint failed: work_order_items_name/);
      addItem({ performer_id: 'u1' });
      addItem({ id: 'i2', service_id: null, name: 'Chain cleaning', performer_id: 'u1' });
      addItem({ id: 'i3', kind: 'material', service_id: null, name: 'Oil filter', unit: 'piece' });
    });

    it('keep the quantity to 0.001 to 1,000 units, the price to 0 to 99,999,999.99 and the discount to 0 to 100%', () => {
      const { update, addOrder, addItem } = withWorkOrders();
      addOrder();
      addItem();

      for (const quantity of [0, 1_000_001]) {
        expect(() => update('work_order_items', `quantity = ${quantity}`)).toThrow(
          /CHECK constraint failed: work_order_items_quantity/,
        );
      }
      // The cap, the price list's, keeps every total a safe integer (WO-010).
      for (const price of [-1, 10_000_000_000]) {
        expect(() => update('work_order_items', `price = ${price}, amount = 0`)).toThrow(
          /CHECK constraint failed: work_order_items_price/,
        );
      }
      for (const discount of [-1, 10_001]) {
        expect(() => update('work_order_items', `discount_bp = ${discount}`)).toThrow(
          /CHECK constraint failed: work_order_items_discount/,
        );
      }
      update('work_order_items', 'quantity = 1, price = 0, amount = 0, discount_bp = 10000');
      update('work_order_items', 'quantity = 1000000, price = 9999999999, discount_bp = 0');
    });

    it('hold an amount, of 0 or more, exactly while the line has a price (decision 3)', () => {
      const { update, addOrder, addItem } = withWorkOrders();
      addOrder();
      addItem();

      for (const set of ['price = NULL', 'amount = NULL', 'amount = -1']) {
        expect(() => update('work_order_items', set), set).toThrow(
          /CHECK constraint failed: work_order_items_amount/,
        );
      }
      update('work_order_items', 'price = NULL, amount = NULL');
    });

    it("refuse another workshop's order, service or performer", () => {
      const { other, addOrder, addItem } = withWorkOrders();
      addOrder();
      addOrder({
        id: 'w2',
        workshop_id: other,
        client_id: 'c2',
        vehicle_id: 'v2',
        created_by: 'u2',
      });

      const rows: readonly Row[] = [
        { work_order_id: 'w2' },
        { service_id: 's2' },
        { performer_id: 'u2' },
      ];
      for (const row of rows) {
        expect(() => addItem(row), JSON.stringify(row)).toThrow(/FOREIGN KEY constraint failed/);
      }
    });
  });

  describe('work_order_assignments', () => {
    it('give an order one responsible person, and as many performers as it needs', () => {
      const { insert, addOrder, addAssignment } = withWorkOrders();
      addOrder();
      insert('users', {
        id: 'u3',
        workshop_id: '0194b3a0-0000-7000-8000-000000000001',
        login: 'mechanic',
        display_name: 'Mechanic',
        password_hash: 'x',
        created_at: 0,
        updated_at: 0,
      });
      addAssignment();

      expect(() => addAssignment({ user_id: 'u3' })).toThrow(
        'UNIQUE constraint failed: work_order_assignments.work_order_id',
      );
      addAssignment({ type: 'performer' });
      addAssignment({ user_id: 'u3', type: 'performer' });
      expect(() => addAssignment({ type: 'performer' })).toThrow(/UNIQUE constraint failed/);
      expect(() => addAssignment({ user_id: 'u3', type: 'helper' })).toThrow(
        /CHECK constraint failed: work_order_assignments_type/,
      );
    });

    it("refuse another workshop's order or user", () => {
      const { other, addOrder, addAssignment } = withWorkOrders();
      addOrder();
      addOrder({
        id: 'w2',
        workshop_id: other,
        client_id: 'c2',
        vehicle_id: 'v2',
        created_by: 'u2',
      });

      const rows: readonly Row[] = [
        { work_order_id: 'w2' },
        { user_id: 'u2' },
        { assigned_by: 'u2' },
      ];
      for (const row of rows) {
        expect(() => addAssignment(row), JSON.stringify(row)).toThrow(
          /FOREIGN KEY constraint failed/,
        );
      }
    });
  });

  it.each(Object.entries(FINAL))(
    'freeze the lines, the assignments and the approvals of an order once it is %s (decision 7)',
    (_status, set) => {
      const { db, update, addOrder, addItem, addAssignment, addApproval } = withWorkOrders();
      addOrder({ status: 'ready' });
      addOrder({ id: 'w2', number: 2 });
      addItem();
      addItem({ id: 'i2', work_order_id: 'w2' });
      addAssignment();
      addApproval();
      update('work_orders', `${set} WHERE id = 'w1'`);

      const lines = 'the lines of a closed or cancelled work order never change';
      expect(() => addItem({ id: 'i3' })).toThrow(lines);
      expect(() => update('work_order_items', "comment = 'late' WHERE id = 'i1'")).toThrow(lines);
      // Nor does a line of an open order move into it.
      expect(() => update('work_order_items', "work_order_id = 'w1' WHERE id = 'i2'")).toThrow(
        lines,
      );
      expect(() => db.prepare("DELETE FROM work_order_items WHERE id = 'i1'").run()).toThrow(lines);
      const assignments = 'the assignments of a closed or cancelled work order never change';
      expect(() => addAssignment({ type: 'performer' })).toThrow(assignments);
      expect(() => update('work_order_assignments', 'assigned_at = 1')).toThrow(assignments);
      expect(() => db.prepare('DELETE FROM work_order_assignments').run()).toThrow(assignments);
      expect(() => addApproval({ id: 'a2', estimate_version: 2 })).toThrow(
        'a closed or cancelled work order takes no new approval',
      );
      // The open order's line still changes, and goes.
      update('work_order_items', "comment = 'on time' WHERE id = 'i2'");
      db.prepare("DELETE FROM work_order_items WHERE id = 'i2'").run();
      expect(db.prepare('SELECT id FROM work_order_items').all()).toEqual([{ id: 'i1' }]);
    },
  );

  it('keep the status history, the approvals and the comments append-only', () => {
    const { db, update, addOrder, addHistory, addApproval, addComment } = withWorkOrders();
    addOrder();
    addHistory();
    addApproval();
    addComment();

    for (const [table, what] of [
      ['work_order_status_history', 'its entries are'],
      ['work_order_approvals', 'approvals are'],
      ['work_order_comments', 'comments are'],
    ] as const) {
      expect(() => update(table, 'created_at = 1')).toThrow(
        `${table} is append-only: ${what} never changed`,
      );
      expect(() => db.prepare(`DELETE FROM ${table}`).run()).toThrow(
        `${table} is append-only: ${what} never removed`,
      );
    }
  });

  it('refuse INSERT OR REPLACE, which would reopen a closed order or rewrite an entry', () => {
    const { db, update, replace, addOrder, addHistory, addApproval, addComment } = withWorkOrders();
    addOrder();
    addHistory();
    addApproval();
    addComment();
    addOrder({ id: 'w2', number: 2, status: 'ready' });
    update('work_orders', `${FINAL.closed} WHERE id = 'w2'`);
    const rowOf = (table: string, id: string) =>
      db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Row;

    // REPLACE deletes the row it replaces, and the DELETE triggers refuse that: they see it only
    // with recursive_triggers on, which openDatabase sets.
    expect(() =>
      replace('work_orders', { ...rowOf('work_orders', 'w2'), status: 'ready', closed_at: null }),
    ).toThrow('work_orders are never deleted');
    for (const [table, id, what] of [
      ['work_order_status_history', 'h1', 'its entries are'],
      ['work_order_approvals', 'a1', 'approvals are'],
      ['work_order_comments', 'm1', 'comments are'],
    ] as const) {
      expect(() => replace(table, { ...rowOf(table, id), created_at: 1 })).toThrow(
        `${table} is append-only: ${what} never removed`,
      );
    }
    expect(db.prepare("SELECT status, closed_at FROM work_orders WHERE id = 'w2'").get()).toEqual({
      status: 'closed',
      closed_at: 2,
    });
  });

  it('put an order on hold, or cancel it, only with a reason (decision 8)', () => {
    const { addOrder, addHistory } = withWorkOrders();
    addOrder();

    for (const status of ['on_hold', 'cancelled']) {
      for (const comment of [null, '']) {
        expect(
          () => addHistory({ id: `h-${status}`, new_status: status, comment }),
          `${status}, ${String(comment)}`,
        ).toThrow(/CHECK constraint failed: work_order_status_history_reason/);
      }
      addHistory({ id: `h-${status}`, old_status: 'accepted', new_status: status, comment: 'Why' });
    }
    // Any other move takes a comment, or none.
    addHistory();
    addHistory({ id: 'h2', old_status: 'quality_check', new_status: 'ready', comment: 'Washed' });
  });

  it("keep an approval's lines to valid JSON", () => {
    const { addOrder, addApproval } = withWorkOrders();
    addOrder();

    for (const items of ['', 'lines', '[{"id": "i1"']) {
      expect(() => addApproval({ items }), items).toThrow(
        /CHECK constraint failed: work_order_approvals_items/,
      );
    }
    addApproval({ items: '[{"id":"i1","kind":"labor","name":"Oil change","amount":150000}]' });
  });

  it('take comments on an order in any status, a closed one too', () => {
    const { update, addOrder, addComment } = withWorkOrders();
    addOrder({ status: 'ready' });
    update('work_orders', FINAL.closed);

    addComment();

    expect(() => addComment({ id: 'm2', text: '' })).toThrow(
      /CHECK constraint failed: work_order_comments_text/,
    );
  });

  it('number the estimates of an order from 1, once each, approved or declined', () => {
    const { addOrder, addApproval } = withWorkOrders();
    addOrder();
    addOrder({ id: 'w2', number: 2 });
    addApproval();

    expect(() => addApproval({ id: 'a2' })).toThrow(
      'UNIQUE constraint failed: work_order_approvals.work_order_id, work_order_approvals.estimate_version',
    );
    expect(() => addApproval({ id: 'a2', estimate_version: 0 })).toThrow(
      /CHECK constraint failed: work_order_approvals_estimate_version/,
    );
    expect(() => addApproval({ id: 'a2', estimate_version: 2, amount: -1 })).toThrow(
      /CHECK constraint failed: work_order_approvals_amount/,
    );
    expect(() => addApproval({ id: 'a2', estimate_version: 2, decision: 'maybe' })).toThrow(
      /CHECK constraint failed: work_order_approvals_decision/,
    );
    // A method release can add, and another order's first estimate.
    addApproval({ id: 'a2', estimate_version: 2, decision: 'declined', method: 'signature' });
    addApproval({ id: 'a3', work_order_id: 'w2' });
  });

  it("refuse a status change, an approval or a comment by another workshop's user", () => {
    const { addOrder, addHistory, addApproval, addComment } = withWorkOrders();
    addOrder();

    expect(() => addHistory({ author_id: 'u2' })).toThrow(/FOREIGN KEY constraint failed/);
    expect(() => addApproval({ recorded_by: 'u2' })).toThrow(/FOREIGN KEY constraint failed/);
    expect(() => addComment({ author_id: 'u2' })).toThrow(/FOREIGN KEY constraint failed/);
  });

  it('keep one counter per workshop and type of document, never below 0', () => {
    const { workshopId, other, insert } = withWorkOrders();
    const counter = (row: Row) =>
      insert('document_counters', {
        workshop_id: workshopId,
        document_type: 'work_order',
        last_number: 0,
        ...row,
      });
    counter({ last_number: 124 });

    expect(() => counter({})).toThrow(
      'UNIQUE constraint failed: document_counters.workshop_id, document_counters.document_type',
    );
    expect(() => counter({ document_type: 'sale', last_number: -1 })).toThrow(
      /CHECK constraint failed: document_counters_last_number/,
    );
    counter({ document_type: 'sale' });
    counter({ workshop_id: other });
  });

  it('give a workshop no print details until the owner sets them (decision 9)', () => {
    const { db, update } = withWorkOrders();

    expect(
      db.prepare("SELECT print_details FROM workshops WHERE name = 'Test workshop'").get(),
    ).toEqual({
      print_details: null,
    });
    update(
      'workshops',
      "print_details = 'Main street 1' || char(10) || 'Phone 000' WHERE name = 'Test workshop'",
    );
    expect(
      db.prepare("SELECT print_details FROM workshops WHERE name = 'Test workshop'").get(),
    ).toEqual({
      print_details: 'Main street 1\nPhone 000',
    });
  });
});
