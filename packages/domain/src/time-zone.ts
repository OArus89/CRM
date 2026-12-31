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

const wallClocks = new Map<string, Intl.DateTimeFormat>();

/**
 * The date, as YYYY-MM-DD, and the hour, 0 to 23, that a clock in the zone TIME_ZONE shows at
 * INSTANT, in epoch milliseconds: what a workshop's day is made of (architecture §9). Whatever
 * the host's own zone and locale.
 */
export function wallClock(
  instant: number,
  timeZone: string,
): { readonly date: string; readonly hour: number } {
  let format = wallClocks.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    });
    wallClocks.set(timeZone, format);
  }
  const parts = format.formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((each) => each.type === type)?.value ?? '';
  return { date: `${part('year')}-${part('month')}-${part('day')}`, hour: Number(part('hour')) };
}
