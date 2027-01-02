// Going back by hand (ADR 0002), finished in the database it put back before the server serves
// anything, as a restore is finished in the database it restores (architecture §15).
import { carryOverOfGoingBack, finishGoingBack, type GoingBackCarryOver } from '@motoservice/api';
import { openDatabaseToRead, type Sqlite } from '@motoservice/db';
import path from 'node:path';
import { readChanges, type DatabaseChange } from './changes.ts';

type Log = { readonly warn: (message: string) => void };

/**
 * Finishes, in DATABASE, open and migrated, each time this VERSION went back by hand that is still
 * tentative (ADR 0002): every session ends, every unused pairing code expires, the devices revoked
 * and users deactivated in the database it replaced stay so, the staff's passwords, logins and
 * permission sets carry over, and the devices paired in it stay paired (finishGoingBack). Run it at
 * every start, before the server serves anything: a start can stop after it put the copy back and
 * before it finished, and the launcher then starts the same version again. Once the version is
 * current, it finished before it reported ready.
 */
export async function finishGoingBackAtStart(options: {
  readonly dataDir: string;
  readonly database: Sqlite;
  readonly version: string;
  readonly log: Log;
}): Promise<void> {
  const changes = await readChanges(options.dataDir);
  for (const change of changes.filter((each) => isGoingBackOf(options.version, each))) {
    const outcome = finishGoingBack(options.database, {
      replaced: change.copy,
      at: change.at,
      carryOver: () => carryOverFrom(path.join(options.dataDir, change.copy), options.log),
      carryOverFailed: (error) => {
        options.log.warn(
          `The staff's accounts couldn't be carried over from ${change.copy}, the database going back replaced, so their passwords, logins and permission sets stay as the copy put back gives them, while devices revoked and users deactivated since it was made stay so: ${messageOf(error)}`,
        );
      },
    });
    if (outcome === 'owners-kept') {
      options.log.warn(
        `Once what changed in ${change.copy}, the database going back replaced, carried over, no active owner was left, so the owners of the copy put back stay active, with the owner preset`,
      );
    }
  }
}

/** Whether CHANGE is VERSION going back by hand, neither kept nor undone yet. */
function isGoingBackOf(version: string, change: DatabaseChange): boolean {
  return (
    change.kind === 'restore' &&
    change.by === version &&
    !change.kept &&
    change.undone === undefined
  );
}

/**
 * What the database in FILE, the copy of the one going back replaced, passes on. A copy that can't
 * be read, such as one a newer version changed past what this one knows, passes on nothing, as a
 * replaced database that can't be read after a restore, and the server says so. One whose staff's
 * accounts alone can't be read still passes on the rest.
 */
function carryOverFrom(file: string, log: Log): GoingBackCarryOver {
  try {
    const db = openDatabaseToRead(file);
    try {
      return carryOverOfGoingBack(db, (error) => {
        log.warn(
          `The staff's accounts in ${file}, the database going back replaced, can't be read, so their passwords, logins and permission sets stay as the copy put back gives them, while devices revoked and users deactivated since it was made stay so, and devices paired since stay paired: ${messageOf(error)}`,
        );
      });
    } finally {
      db.close();
    }
  } catch (error) {
    log.warn(
      `${file}, the database going back replaced, can't be read, so devices revoked and users deactivated since the copy put back was made keep what that copy gives them, as do the staff's passwords, logins and permission sets, and devices paired since pair again: ${messageOf(error)}`,
    );
    return { revokedDevices: [], deactivatedUsers: [], accounts: null, pairedDevices: [] };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
