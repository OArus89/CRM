import { describe, expect, it } from 'vitest';
import { isUniqueViolation } from './constraints.ts';
import { services } from './schema.ts';
import { migratedDatabase } from './test-support.ts';

/** What SQLite throws for the write WRITE; fails the test if it throws nothing. */
function errorOf(write: () => unknown): unknown {
  try {
    write();
  } catch (error) {
    return error;
  }
  throw new Error('The write succeeded');
}

describe('isUniqueViolation', () => {
  const activeName = [services.workshopId, services.categoryKey, services.nameKey] as const;

  it('tells the unique index that SQLite refused a row by from the others', () => {
    const { db, workshopId } = migratedDatabase();
    const insert = db.prepare(
      "INSERT INTO services (id, workshop_id, name, name_key, category_key, price, unit, created_at, updated_at) VALUES (?, ?, 'Oil change', 'oil change', '', 150000, 'service', 0, 0)",
    );
    insert.run('s1', workshopId);

    // The partial index services_active_name: two active services with one name in a category.
    const clash = errorOf(() => insert.run('s2', workshopId));
    // The primary key, and a CHECK constraint.
    const sameId = errorOf(() =>
      db
        .prepare(
          "INSERT INTO services (id, workshop_id, name, name_key, price, unit, created_at, updated_at) VALUES ('s1', ?, 'Other', 'other', 0, 'service', 0, 0)",
        )
        .run(workshopId),
    );
    const negative = errorOf(() =>
      db.prepare("UPDATE services SET price = -1 WHERE id = 's1'").run(),
    );

    expect(isUniqueViolation(clash, activeName)).toBe(true);
    expect(isUniqueViolation(clash, [services.workshopId, services.nameKey])).toBe(false);
    expect(isUniqueViolation(sameId, activeName)).toBe(false);
    expect(isUniqueViolation(negative, activeName)).toBe(false);
    expect(isUniqueViolation(new Error(String(clash)), activeName)).toBe(false);
    expect(isUniqueViolation(undefined, activeName)).toBe(false);
  });
});
