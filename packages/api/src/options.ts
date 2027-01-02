import type { Backup, BackupFailureReason } from '@motoservice/contracts';
import type { Sqlite } from '@motoservice/db';
import type { Readable } from 'node:stream';
import type { AuthSettings } from './platform/auth/caller.ts';
import type { Accounts, CarryOverOutcome } from './modules/users/carry-over.ts';
import type { OwnPasswordLimit } from './platform/auth/own-password.ts';

/** How a new device finds and trusts this server (architecture §7.3, §7.4). */
export interface PairingInfo {
  /** The SHA-256 of the workshop CA certificate, as the bootstrap page shows it. */
  readonly caFingerprint: string;
  /** The bootstrap page's address, such as http://192.168.1.236:8088/; null without a LAN address. */
  readonly bootstrapUrl: string | null;
  /** The pairing QR code's text with CODE in it (format 1); null without a LAN address. */
  qrText(code: string): string | null;
}

/** What came of a backup made on demand. */
export type BackupOutcome =
  | { readonly kind: 'made'; readonly backup: Backup }
  /** ERROR says why, for the server's log; REASON, for the client. */
  | { readonly kind: 'failed'; readonly reason: BackupFailureReason; readonly error: unknown }
  /** The server is stopping, and starts no backup. */
  | { readonly kind: 'stopped' };

/**
 * What the database a restore replaces knows and the restored one may not. Devices revoked and
 * users deactivated since the backup was made would otherwise get their access back, so the
 * restored database takes it away again; and the staff's passwords, logins and permission sets
 * carry over (docs/modules/users.md, Restores and going back). The device that asks for the
 * restore stays paired, should the backup not know it: its user would otherwise have no device
 * left to sign in on.
 */
export interface CarryOver {
  readonly revokedDevices: readonly { readonly id: string; readonly revokedAt: number }[];
  readonly deactivatedUsers: readonly string[];
  readonly requestingDevice: PairedDevice | null;
  /** The staff's accounts in it; null when it can't be read, so that nothing carries over. */
  readonly accounts: Accounts | null;
}

/**
 * A paired device, as a database put in place of another needs it to keep it paired: the device
 * that asks for a restore, or one paired since the copy that going back by hand puts back was made.
 */
export interface PairedDevice {
  readonly id: string;
  readonly kind: 'pc' | 'phone';
  readonly name: string;
  readonly credentialHash: string;
  readonly lastSeenAt: number | null;
  readonly createdAt: number;
}

/**
 * Who asks for a restore: a signed-in user on a paired device, or the owner a server made, signed
 * in as admin on a PC of a server that waits for its setup or runs in safe mode, which the restored
 * data pairs as NEW_DEVICE, since it knows neither that owner nor that PC.
 */
export type RestoreRequest =
  | {
      readonly requestedBy: { readonly userId: string; readonly deviceId: string };
      readonly newDevice: null;
    }
  | { readonly requestedBy: null; readonly newDevice: PairedDevice };

/** What came of asking for a restore. */
export type RestoreRequestOutcome =
  /** Asked for: the server restores the backup as it starts again (restart). */
  | { readonly kind: 'requested' }
  | { readonly kind: 'not-found' }
  /** The backup failed its check, and can't be restored. */
  | { readonly kind: 'damaged' }
  /** The backup was made before the setup: it holds no workshop, and restoring it would wipe all. */
  | { readonly kind: 'before-setup' }
  /** A newer version of the server made the backup: this one can't open its database. */
  | { readonly kind: 'too-new' }
  /** The disk has too little room to unpack the backup. */
  | { readonly kind: 'no-space' }
  /**
   * Once what changed since it was made carried over, no active user with the owner preset would
   * be left (docs/modules/users.md, decision 5): a newer backup may do.
   */
  | { readonly kind: 'leaves-no-owner' }
  /** A restore is already asked for. */
  | { readonly kind: 'pending' }
  /** The server is stopping, and asks for nothing more. */
  | { readonly kind: 'stopped' }
  /** ERROR says why, for the server's log. */
  | { readonly kind: 'failed'; readonly error: unknown };

/** What came of taking in a backup sent to the server, such as one a PC uploads. */
export type ReceiveOutcome =
  /** Checked and named, the server lists it: a backup of its name there already, if any, as it is. */
  | { readonly kind: 'received'; readonly backup: Backup }
  /** It failed its check, as a restore checks one, or is no backup at all. */
  | { readonly kind: 'damaged' }
  /** It was made before the setup: it holds no workshop, and no restore would take it. */
  | { readonly kind: 'before-setup' }
  /** A newer version of the server made it: this one can't open its database. */
  | { readonly kind: 'too-new' }
  /** The disk has too little room for it, or to check it. */
  | { readonly kind: 'no-space' }
  /** Another backup made at the same time, which passes its check, has its name. */
  | { readonly kind: 'exists' }
  /** It broke off before all of it arrived, as a lost connection leaves it. */
  | { readonly kind: 'incomplete' }
  /** A restore is asked for: the server restarts to carry it out. */
  | { readonly kind: 'pending' }
  /** The server is stopping, and takes nothing more in. */
  | { readonly kind: 'stopped' }
  /** ERROR says why, for the server's log. */
  | { readonly kind: 'failed'; readonly error: unknown };

/** The latest restore, which the server carried out as it started. */
export interface RestoreResult {
  readonly at: number;
  readonly backup: string;
  /** When the backup was made, as its name says; null for a name that says nothing. */
  readonly backupCreatedAt: number | null;
  readonly outcome: 'restored' | 'failed';
  /** Why it failed; null once restored. The backup is checked as the restore is asked for. */
  readonly reason: 'failed' | null;
  /**
   * What the restore did with the staff's passwords, logins and permission sets of the database it
   * replaced; null for one that failed, or that a release before this one carried out.
   */
  readonly carryOver: CarryOverOutcome | null;
}

/** The backups of the workshop's data, which the server makes (architecture §15). */
export interface BackupService {
  /** The backups the server keeps, the newest first. */
  list(): Promise<readonly Backup[]>;
  /**
   * The latest failure, while no backup has succeeded since, when the schedule tries again, and
   * the latest restore.
   */
  status(): {
    readonly lastFailure: { readonly at: number; readonly reason: BackupFailureReason } | null;
    readonly retryAt: number | null;
    readonly lastRestore: RestoreResult | null;
  };
  /** The hour each day's backup is due from, and how many days and weeks keep their newest. */
  readonly schedule: {
    readonly dailyHour: number;
    readonly keptDaily: number;
    readonly keptWeekly: number;
  };
  /** Makes a backup now, once whatever runs is done; it counts only once it passes its check. */
  create(): Promise<BackupOutcome>;
  /** The file of the backup NAME, for a download; undefined when the server keeps none so named. */
  fileOf(name: string): Promise<string | undefined>;
  /**
   * Asks for the backup NAME to be restored as the server starts again, once whatever runs is
   * done and the backup, unpacked, has passed its check. From then on, no backup starts, and the
   * server restarts by itself shortly should restart not be called.
   */
  requestRestore(name: string, request: RestoreRequest): Promise<RestoreRequestOutcome>;
  /**
   * Takes in the SIZE bytes of a backup that SOURCE sends, such as one a PC uploads, once whatever
   * runs is done: checked as a restore checks one, it takes the name of the backup it is, and
   * `list` lists it. SOURCE is left as it is on a refusal, so that the sender can be answered.
   */
  receive(source: Readable, size: number): Promise<ReceiveOutcome>;
  /** Stops the server and starts it again, as a requested restore needs. */
  restart(): void;
}

/** What the composition root tells the API about the running release. */
export type ApiOptions = {
  /** The running server release, such as 1.4.0-canary.7, or 0.0.0-dev. */
  readonly serverVersion: string;
  /** The APK this server offers (architecture §13), or null when it has none. */
  readonly latestApp: {
    readonly versionCode: number;
    readonly versionName: string;
    readonly sha256: string;
  } | null;
  /** The workshop's database, opened and migrated. */
  readonly database: Sqlite;
  /** How long sessions last; the defaults otherwise. */
  readonly auth?: Partial<AuthSettings>;
  /** The server's clock, which sets every timestamp (architecture §9); tests replace it. */
  readonly clock?: () => number;
  /**
   * How a new device finds this server, once both servers listen, so that their ports are known;
   * undefined before that.
   */
  readonly pairing?: () => PairingInfo | undefined;
  /** The backups, once the server runs them; undefined before that. */
  readonly backups?: () => BackupService | undefined;
  /**
   * Whether the server runs in safe mode (architecture §15): it found the workshop's database
   * damaged, so DATABASE is an empty one, and the API serves only what restores a backup.
   */
  readonly safeMode?: boolean;
};

/** What modules get: the options, with the defaults filled in. */
export type ApiContext = {
  readonly db: Sqlite;
  readonly clock: () => number;
  readonly auth: AuthSettings;
  /**
   * The one limit on guesses of a signed-in user's own password, which changing it, confirming a
   * change to the owners and confirming a restore share (docs/modules/users.md, Passwords).
   */
  readonly ownPassword: OwnPasswordLimit;
  readonly pairing: () => PairingInfo | undefined;
  readonly backups: () => BackupService | undefined;
  readonly safeMode: boolean;
};
