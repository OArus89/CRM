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
};
