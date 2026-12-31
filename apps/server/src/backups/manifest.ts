import type { BackupFailureReason } from '@motoservice/contracts';
import { z } from 'zod';

/** The backups, in the data folder (architecture §15). */
export const BACKUPS_DIR = 'backups';

/** An archive's first entry: what it holds, with each file's size and SHA-256. */
export const MANIFEST_ENTRY = 'manifest.json';

/** The database in an archive: a copy made through SQLite's online backup API. */
export const DATABASE_ENTRY = 'database.db';

/** The folders of the data folder a backup holds besides the database, as they are named there. */
export const BACKED_UP_FOLDERS = ['tls', 'attachments'] as const;

/** A backup that can't be made or read, or that holds what no backup holds. */
export class BackupError extends Error {
  override readonly name = 'BackupError';
  /** Why, as a client is told: too little disk space, a failed check, or anything else. */
  readonly reason: BackupFailureReason;

  constructor(message: string, options?: ErrorOptions & { readonly reason?: BackupFailureReason }) {
    super(message, options);
    this.reason = options?.reason ?? 'failed';
  }
}

/**
 * A path a backup may hold, as an archive writes it: the database, or a file under one of its
 * folders, with `/` between parts and no part that is empty, `.` or `..`.
 */
export function isBackedUpPath(entry: string): boolean {
  if (entry === DATABASE_ENTRY) return true;
  const parts = entry.split('/');
  return parts.length > 1 && isFolderPath(parts);
}

/** A folder a backup may hold, written with or without a trailing `/`. */
export function isBackedUpFolder(entry: string): boolean {
  return isFolderPath(entry.replace(/\/$/, '').split('/'));
}

function isFolderPath(parts: readonly string[]): boolean {
  const [top] = parts;
  return (
    (BACKED_UP_FOLDERS as readonly string[]).includes(top ?? '') &&
    parts.every((part) => part !== '' && part !== '.' && part !== '..' && !part.includes('\\'))
  );
}

const fileSchema = z.object({
  path: z.string().refine(isBackedUpPath, 'not a path a backup holds'),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

export type BackedUpFile = z.output<typeof fileSchema>;

export const manifestSchema = z.object({
  format: z.literal(1),
  /** The version of the server that made it. */
  appVersion: z.string().min(1),
  /** How many migrations its database holds. */
  schemaVersion: z.number().int().nonnegative(),
  /** When it was made, in epoch milliseconds. */
  createdAt: z.number().int().nonnegative(),
  /** Every file it holds but the manifest, sorted by path. */
  files: z.array(fileSchema),
});

export type BackupManifest = z.output<typeof manifestSchema>;

/** The name of a backup made at NOW: its time in UTC, so that names sort by age. */
export function backupFileName(now: number): string {
  return `motoservice-${new Date(now).toISOString().replaceAll(':', '-')}.tar.gz`;
}

const BACKUP_NAME = /^motoservice-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2}\.\d{3})Z\.tar\.gz$/;

/** When the backup of file name NAME was made, as `backupFileName` wrote it; undefined for any other name. */
export function backupTimeOf(name: string): number | undefined {
  const match = BACKUP_NAME.exec(name);
  if (match === null) return undefined;
  const [, date, hours, minutes, seconds] = match;
  const time = Date.parse(`${date}T${hours}:${minutes}:${seconds}Z`);
  return Number.isNaN(time) || backupFileName(time) !== name ? undefined : time;
}
