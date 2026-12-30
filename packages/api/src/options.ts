import type { Sqlite } from '@motoservice/db';
import type { AuthSettings } from './platform/auth/caller.ts';

/**
 * The one-time code that sets up a server not set up yet (architecture §6, First run). The server
 * makes it at start-up and keeps it in a file, so that it outlives restarts.
 */
export interface SetupCode {
  /** As the server made it, such as 7KQ4-M2XD-9H3B. */
  readonly code: string;
  /** Called once the server is set up, to forget the code. */
  spend(): Promise<void>;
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
  /** The setup code, while the server is not set up; without it, nothing can set it up. */
  readonly setupCode?: SetupCode;
  /** How long sessions last; the defaults otherwise. */
  readonly auth?: Partial<AuthSettings>;
  /** The server's clock, which sets every timestamp (architecture §9); tests replace it. */
  readonly clock?: () => number;
};

/** What modules get: the options, with the defaults filled in. */
export type ApiContext = {
  readonly db: Sqlite;
  readonly clock: () => number;
  readonly auth: AuthSettings;
  readonly setupCode: SetupCode | undefined;
};
