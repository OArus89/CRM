import { fill, formatUtcOffset, ru } from '@motoservice/i18n';

/**
 * ZONE if the browser can show times in it, otherwise UTC: a host whose own zone is unknown may
 * report one Intl can't use, such as Etc/Unknown.
 */
export function usableTimeZone(zone: string | undefined): string {
  if (zone === undefined || zone === '') return 'UTC';
  try {
    void new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone;
  } catch {
    return 'UTC';
  }
}

/** The browser's own time zone, which the workshop is most likely in. */
export function browserTimeZone(): string {
  return usableTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
}

/** Every time zone the browser knows, SELECTED among them, with its offset from UTC at NOW. */
export function timeZoneOptions(
  selected: string,
  now = Date.now(),
): { zone: string; label: string }[] {
  const zones = new Set(Intl.supportedValuesOf('timeZone'));
  zones.add(selected);
  return [...zones].sort().map((zone) => ({
    zone,
    label: fill(ru.app.setup.workshop.zoneOption, {
      zone: zone.replaceAll('_', ' '),
      offset: formatUtcOffset(zone, now),
    }),
  }));
}
