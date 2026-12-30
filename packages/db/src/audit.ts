import type { Sqlite } from './database.ts';
import { newId } from './ids.ts';
import { ormOf } from './orm.ts';
import { auditLog } from './schema.ts';

/** One change, as audit_log keeps it. */
export interface AuditEntry {
  readonly workshopId: string;
  /** The server's time of the change. */
  readonly at: number;
  /** The user who made it; none for the server's own work. */
  readonly actorId?: string | undefined;
  /** The paired device the request came from. */
  readonly deviceId?: string | undefined;
  /** What happened, such as work_order.status_changed. */
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  /**
   * The fields that changed, each with its value before and after. Only what the change touched:
   * the log never copies full personal data (CLAUDE.md, Audit).
   */
  readonly changes?:
    Readonly<Record<string, readonly [before: unknown, after: unknown]>> | undefined;
}

/**
 * Records a change in audit_log (CLAUDE.md, Audit) and returns the entry's ID. It must run in the
 * transaction that makes the change, so that the entry and the change commit or roll back
 * together; outside a transaction, it throws.
 */
export function recordAudit(db: Sqlite, entry: AuditEntry): string {
  if (!db.inTransaction) {
    throw new Error('An audit entry is written in the transaction of the change it records');
  }
  const id = newId(entry.at);
  ormOf(db)
    .insert(auditLog)
    .values({
      id,
      workshopId: entry.workshopId,
      at: entry.at,
      actorId: entry.actorId ?? null,
      deviceId: entry.deviceId ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      changes: entry.changes === undefined ? null : JSON.stringify(entry.changes),
    })
    .run();
  return id;
}
