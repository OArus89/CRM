import type { Migration } from '@motoservice/db';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, open, rename, rm, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { syncToDisk } from '../host/index.ts';
import {
  BackupError,
  backupFileName,
  backupTimeOf,
  DATABASE_ENTRY,
  type BackupManifest,
} from './manifest.ts';
import { madeAfterSetup } from './restore.ts';
import { mebibytes, sha256Of } from './tree.ts';
import { checkUnpacked, readManifest, unpackBackup, verifyBackup } from './verify.ts';

/** How the folder a backup arrives in, in backups/, starts: one left behind goes at start-up. */
const ARRIVING_PREFIX = '.upload-';
const ARCHIVE = 'archive.tar.gz';

/** Why the server doesn't take in a backup sent to it. */
export type ReceiveRefusalReason =
  'damaged' | 'before-setup' | 'too-new' | 'no-space' | 'exists' | 'incomplete';

/** A backup sent to the server that it doesn't take in: REASON says why, the message more. */
export class ReceiveRefusal extends Error {
  readonly reason: ReceiveRefusalReason;

  constructor(reason: ReceiveRefusalReason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ReceiveRefusal';
    this.reason = reason;
  }
}

/** A backup that arrived in full, in a folder of its own in backups/, not yet checked or named. */
export type Arrived = {
  readonly folder: string;
  readonly archive: string;
  readonly size: number;
  readonly sha256: string;
};

type Space = {
  /** The bytes free on the disk that holds DIR. */
  readonly freeBytes: (dir: string) => Promise<number>;
  /** What stays free beyond what the backup needs. */
  readonly margin: number;
};

/**
 * Writes the SIZE bytes of a backup that SOURCE sends, such as a PC's upload, into a new folder in
 * BACKUPS_DIR, and onto the disk (architecture §15). Refused when the disk has too little room for
 * it, and when SOURCE breaks off or ends early, as a lost connection leaves it: then nothing stays.
 * SOURCE is left as it is on a failure, so that the PC that sends it can still be answered, but
 * when nothing of it arrives for IDLE_MS: a connection that died without a word keeps it waiting
 * otherwise, and its file with it. Then SOURCE is destroyed.
 */
export async function receive(
  source: Readable,
  options: Space & {
    readonly backupsDir: string;
    readonly size: number;
    readonly idleMs: number;
  },
): Promise<Arrived> {
  // The loop below sees SOURCE break off, even before it starts; meanwhile, an error with no
  // listener would take the server down.
  source.on('error', () => undefined);
  const needed = options.size + options.margin;
  await mkdir(options.backupsDir, { recursive: true });
  const free = await options.freeBytes(options.backupsDir);
  if (free < needed) {
    throw new ReceiveRefusal(
      'no-space',
      `there is too little free disk space for it: ${mebibytes(free)} free, ${mebibytes(needed)} needed`,
    );
  }
  const folder = await mkdtemp(path.join(options.backupsDir, ARRIVING_PREFIX));
  try {
    const archive = path.join(folder, ARCHIVE);
    const hash = createHash('sha256');
    let size = 0;
    // Readable by the service user alone, as a backup the server makes: it holds the CA's key.
    const file = await open(archive, 'wx', 0o600);
    try {
      const chunks = source.iterator({ destroyOnReturn: false }) as AsyncIterator<Buffer>;
      try {
        for (;;) {
          let next: IteratorResult<Buffer>;
          // Counts the wait for the next bytes alone, not the time it takes to write them.
          const idle = whenIdle(source, options.idleMs);
          try {
            next = await chunks.next();
          } catch (error) {
            throw new ReceiveRefusal(
              'incomplete',
              `it broke off after ${size} of its ${options.size} bytes: ${messageOf(error)}`,
              { cause: error },
            );
          } finally {
            idle.cancel();
          }
          if (next.done === true) break;
          size += next.value.length;
          hash.update(next.value);
          await writeAll(file, next.value);
        }
      } finally {
        await chunks.return?.();
      }
      await file.sync();
    } finally {
      await file.close();
    }
    if (size !== options.size) {
      throw new ReceiveRefusal(
        'incomplete',
        `${size} bytes of it arrived, where it was to have ${options.size}`,
      );
    }
    return { folder, archive, size, sha256: hash.digest('hex') };
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw refusalOf(error);
  }
}

/**
 * Destroys SOURCE once IDLE_MS pass without cancel. A server busy for that long fires the timer
 * before it reads what arrived meanwhile: what is waiting gets its turn first, which cancels it.
 */
export function whenIdle(source: Readable, idleMs: number): { readonly cancel: () => void } {
  let waiting = true;
  let check: NodeJS.Immediate | undefined;
  const timer = setTimeout(() => {
    check = setImmediate(() => {
      if (waiting) source.destroy(new Error(`nothing of it arrived for ${idleMs / 1000} s`));
    });
  }, idleMs);
  return {
    cancel: () => {
      waiting = false;
      clearTimeout(timer);
      if (check !== undefined) clearImmediate(check);
    },
  };
}

async function writeAll(file: FileHandle, chunk: Buffer): Promise<void> {
  for (let offset = 0; offset < chunk.length;) {
    const { bytesWritten } = await file.write(chunk, offset, chunk.length - offset);
    offset += bytesWritten;
  }
}

/**
 * Checks the backup that ARRIVED, as a restore checks one, and gives it the name of the backup it
 * is, in BACKUPS_DIR, where the server lists it (architecture §15). A backup of that name there
 * already stays when it is the same file, and is replaced when it fails its check: the copy kept
 * elsewhere of a backup that the server's disk damaged has its name. Another that passes its check
 * keeps its name, and this one is refused.
 */
export async function adopt(
  arrived: Arrived,
  options: Space & {
    readonly backupsDir: string;
    readonly migrations: readonly Migration[];
    readonly log: { readonly warn: (message: string) => void };
  },
): Promise<{ readonly name: string; readonly createdAt: number }> {
  try {
    const manifest = await readManifest(arrived.archive);
    if (manifest.schemaVersion > options.migrations.length) {
      throw new ReceiveRefusal(
        'too-new',
        `it was made by MotoService ${manifest.appVersion}, whose database is newer than this server's: update the server first`,
      );
    }
    const name = nameOf(manifest);
    const needed = manifest.files.reduce((sum, file) => sum + file.size, 0) + options.margin;
    const free = await options.freeBytes(options.backupsDir);
    if (free < needed) {
      throw new ReceiveRefusal(
        'no-space',
        `there is too little free disk space to check it: ${mebibytes(free)} free, ${mebibytes(needed)} needed`,
      );
    }
    const unpacked = await unpackBackup(arrived.archive, arrived.folder, { manifest });
    try {
      const check = await checkUnpacked(unpacked, options.migrations);
      if (check.problems.length > 0) throw new ReceiveRefusal('damaged', check.problems.join('; '));
      if (!madeAfterSetup(path.join(unpacked, DATABASE_ENTRY))) {
        throw new ReceiveRefusal(
          'before-setup',
          'it was made before the setup was done, so it holds nothing of the workshop',
        );
      }
    } finally {
      await rm(unpacked, { recursive: true, force: true });
    }
    await place(arrived, path.join(options.backupsDir, name), options);
    await syncToDisk(options.backupsDir);
    return { name, createdAt: manifest.createdAt };
  } catch (error) {
    throw refusalOf(error);
  }
}

/** The name the server that made the backup MANIFEST describes gave it. */
function nameOf(manifest: BackupManifest): string {
  let name: string | undefined;
  try {
    name = backupFileName(manifest.createdAt);
  } catch {
    // A time no date can hold.
  }
  // One past the year 9999, say, would name a file that the server never lists.
  if (name === undefined || backupTimeOf(name) !== manifest.createdAt) {
    throw new ReceiveRefusal(
      'damaged',
      `its manifest gives a time that names no backup: ${manifest.createdAt}`,
    );
  }
  return name;
}

/** Gives the archive that ARRIVED the name TARGET, or keeps the backup there, as `adopt` says. */
async function place(
  arrived: Arrived,
  target: string,
  options: {
    readonly migrations: readonly Migration[];
    readonly log: { readonly warn: (message: string) => void };
  },
): Promise<void> {
  try {
    // A link, as a backup the server makes takes its name, so that none is replaced unseen.
    await link(arrived.archive, target);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const name = path.basename(target);
  if ((await sha256Of(target)) === arrived.sha256) return;
  const there = await verifyBackup(target, {
    scratchDir: arrived.folder,
    migrations: options.migrations,
  });
  if (there.problems.length === 0) {
    throw new ReceiveRefusal(
      'exists',
      `the server has another backup made at the same time, ${name}, which passes its check`,
    );
  }
  options.log.warn(
    `The backup ${name} fails its check (${there.problems.join('; ')}): the copy received replaces it`,
  );
  await rename(arrived.archive, target);
}

/** ERROR, as the refusal it makes: a damaged backup, or a full disk; anything else as it is. */
function refusalOf(error: unknown): unknown {
  if (error instanceof ReceiveRefusal) return error;
  if (error instanceof BackupError) {
    return new ReceiveRefusal('damaged', error.message, { cause: error });
  }
  if ((error as NodeJS.ErrnoException | null)?.code === 'ENOSPC') {
    return new ReceiveRefusal('no-space', `the disk is full: ${messageOf(error)}`, {
      cause: error,
    });
  }
  return error;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
