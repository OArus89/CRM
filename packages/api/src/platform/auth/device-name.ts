/** What a User-Agent says of the browser, the first that matches: Edge and others also say Chrome. */
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/YaBrowser\//, 'Yandex Browser'],
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\bOPR\/|\bOpera\b/, 'Opera'],
  [/\bFirefox\/|\bFxiOS\//, 'Firefox'],
  // Headless Chrome, as tests drive it, says HeadlessChrome.
  [/(?:\b|Headless)Chrome\/|\bCriOS\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
];

/** And of its system: Android's also says Linux, and an iPhone's says like Mac OS X. */
const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/\bWindows\b/, 'Windows'],
  [/\bAndroid\b/, 'Android'],
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS'],
  [/\bLinux\b/, 'Linux'],
];

/** The name of a browser whose User-Agent says nothing this module knows. */
export const UNKNOWN_BROWSER = 'Browser';

/**
 * A name for a browser that pairs by signing in (architecture §7.3), made from its User-Agent so
 * that the owner can tell it in the list of devices: its browser and its system, such as
 * "Chrome · Windows", or the one of them it tells.
 */
export function deviceNameOf(userAgent: string | undefined): string {
  const text = userAgent ?? '';
  const browser = BROWSERS.find(([pattern]) => pattern.test(text))?.[1];
  const system = SYSTEMS.find(([pattern]) => pattern.test(text))?.[1];
  const parts = [browser, system].filter((part) => part !== undefined);
  return parts.length === 0 ? UNKNOWN_BROWSER : parts.join(' · ');
}
