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

/** The most characters a path in a manifest may take: far more than any backup's. */
const MAX_PATH_CHARACTERS = 1024;

/** The most characters the version that made a backup may take. */
const MAX_VERSION_CHARACTERS = 100;

const fileSchema = z.object({
  path: z.string().max(MAX_PATH_CHARACTERS).refine(isBackedUpPath, 'not a path a backup holds'),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

export type BackedUpFile = z.output<typeof fileSchema>;

export const manifestSchema = z.object({
  format: z.literal(1),
  /** The version of the server that made it. */
  appVersion: z.string().min(1).max(MAX_VERSION_CHARACTERS),
  /** How many migrations its database holds. */
  schemaVersion: z.number().int().nonnegative(),
  /** When it was made, in epoch milliseconds. */
  createdAt: z.number().int().nonnegative(),
  /** Every file it holds but the manifest, sorted by path. */
  files: z.array(fileSchema),
});

export type BackupManifest = z.output<typeof manifestSchema>;

/** A manifest with its files still to check, one by one. */
const manifestTopSchema = manifestSchema.extend({
  files: z.custom<unknown[]>((value) => Array.isArray(value), 'not a list'),
});

/**
 * The fewest characters a manifest takes for each object or array, and for each comma, with room
 * to spare: each file takes about 100, for one object, three commas and its SHA-256 of 64.
 */
const CHARACTERS_PER_OBJECT = 32;
const CHARACTERS_PER_COMMA = 16;

/**
 * The manifest TEXT holds, or a BackupError that says briefly what is wrong with it. JSON.parse
 * builds all of a text at once, a value for each element: the 22 million empty objects that 64 MiB
 * can hold take about 1.4 GB. So a text with more objects, arrays or commas than a manifest of its
 * length can hold is refused before it is parsed. Its files are checked one by one, and the first
 * that is wrong is named, rather than each.
 */
export function parseManifest(text: string): BackupManifest {
  const { nested, commas } = structureOf(text);
  const mostNested = Math.floor(text.length / CHARACTERS_PER_OBJECT) + 2;
  if (nested > mostNested) {
    throw new BackupError(
      `its manifest holds ${nested} objects and arrays, more than the ${mostNested} a manifest of ${text.length} characters can`,
    );
  }
  // Its own fields take four.
  const mostCommas = Math.floor(text.length / CHARACTERS_PER_COMMA) + 4;
  if (commas > mostCommas) {
    throw new BackupError(
      `its manifest holds ${commas} commas, more than the ${mostCommas} a manifest of ${text.length} characters can`,
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    // V8 quotes only the start of the text.
    throw new BackupError(`its manifest can't be read: ${String(error)}`, { cause: error });
  }
  const top = manifestTopSchema.safeParse(value);
  if (!top.success) throw new BackupError(`its manifest can't be read: ${firstIssue(top.error)}`);
  const files: BackedUpFile[] = [];
  for (const [index, entry] of top.data.files.entries()) {
    const file = fileSchema.safeParse(entry);
    if (!file.success) {
      throw new BackupError(
        `its manifest can't be read: ${firstIssue(file.error, ['files', index])}`,
      );
    }
    files.push(file.data);
  }
  return { ...top.data, files };
}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const OPEN_BRACE = 0x7b;
const OPEN_BRACKET = 0x5b;

/** How many objects and arrays, and how many commas, the JSON TEXT holds outside its strings. */
function structureOf(text: string): { readonly nested: number; readonly commas: number } {
  let nested = 0;
  let commas = 0;
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (inString) {
      // What a backslash escapes, such as a quote, is part of the string.
      if (code === BACKSLASH) index += 1;
      else if (code === QUOTE) inString = false;
    } else if (code === QUOTE) {
      inString = true;
    } else if (code === OPEN_BRACE || code === OPEN_BRACKET) {
      nested += 1;
    } else if (code === COMMA) {
      commas += 1;
    }
  }
  return { nested, commas };
}

/** The first issue zod found, and where, after AT: zod finds every one, which can be millions. */
function firstIssue(error: z.ZodError, at: readonly PropertyKey[] = []): string {
  const [issue] = error.issues;
  if (issue === undefined) return 'zod gives no reason';
  return `${[...at, ...issue.path].map(String).join('.')}: ${issue.message}`;
}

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
