import type { Backup, BackupFailureReason } from '@motoservice/contracts';
import type { Sqlite } from '@motoservice/db';
import type { AuthSettings } from './platform/auth/caller.ts';

/**
 * The code that sets up a new server (architecture §6, First run). The server makes it at start-up
 * and keeps it in a file, so that it outlives restarts, until the setup is done.
 */
export interface SetupCode {
  /** As the server made it, such as 7KQ4-M2XD-9H3B. */
  readonly code: string;
  /** Called once the setup is done, when a device first reaches the server: forgets the code. */
  spend(): Promise<void>;
}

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

/** The backups of the workshop's data, which the server makes (architecture §15). */
export interface BackupService {
  /** The backups the server keeps, the newest first. */
  list(): Promise<readonly Backup[]>;
  /** The latest failure, while no backup has succeeded since, and when the schedule tries again. */
  status(): {
    readonly lastFailure: { readonly at: number; readonly reason: BackupFailureReason } | null;
    readonly retryAt: number | null;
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
  /** The setup code, until the setup is done (setupStage); without it, nothing can set it up. */
  readonly setupCode?: SetupCode;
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
};

/** What modules get: the options, with the defaults filled in. */
export type ApiContext = {
  readonly db: Sqlite;
  readonly clock: () => number;
  readonly auth: AuthSettings;
  readonly setupCode: SetupCode | undefined;
  readonly pairing: () => PairingInfo | undefined;
  readonly backups: () => BackupService | undefined;
};
