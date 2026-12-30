/** What IANA zone names look like, such as Europe/Moscow or UTC: never an offset such as +03:00. */
const ZONE_NAME = /^[A-Za-z][\w+-]*(?:\/[\w+-]+)*$/;

/**
 * NAME as the time zone database spells it, such as Europe/Moscow for europe/moscow, or undefined
 * when it names no zone. A workshop's instants are shown in its zone (architecture §9).
 */
export function canonicalTimeZone(name: string): string | undefined {
  if (!ZONE_NAME.test(name)) return undefined;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    // RangeError: no such zone.
    return undefined;
  }
}
