import { formatMoneyDecimal, type Money } from '@motoservice/domain';
import { ru } from './ru.ts';

/*
 * Numbers, money, plurals and dates in Russian, through Intl with ru-RU (architecture §12).
 * Nothing here reads the host's timezone or locale: a time is shown in the workshop's timezone,
 * which the caller passes in.
 */

const LOCALE = 'ru-RU';

/** A decimal written out, which Intl formats exactly, never through a float. */
type Decimal = `${number}`;

const moneyFormats = new Map<string, Intl.NumberFormat>();

/** An amount in the workshop's currency, such as «1 234,50 ₽». */
export function formatMoney(amount: Money, currency: string): string {
  let format = moneyFormats.get(currency);
  if (format === undefined) {
    format = new Intl.NumberFormat(LOCALE, { style: 'currency', currency });
    moneyFormats.set(currency, format);
  }
  return format.format(formatMoneyDecimal(amount) as Decimal);
}

const quantityFormat = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 3 });

/** A quantity, which is held in thousandths, such as «1,5» for 1500. */
export function formatQuantity(thousandths: number): string {
  return quantityFormat.format(scaled(thousandths, 3));
}

const integerFormat = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });

/** A whole number, with its digits in groups: «12 345». */
export function formatInteger(value: number): string {
  if (!Number.isSafeInteger(value)) throw new RangeError(`Not a whole number: ${value}`);
  return integerFormat.format(value);
}

const tenthsFormat = new Intl.NumberFormat(LOCALE, {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/**
 * A mileage or engine-hours reading in its unit (spec §6): mileage in whole kilometres or miles,
 * «12 345 км» or «12 345 миль», and engine hours, which are held in tenths of an hour, with their
 * tenth, «123,4 ч» for 1234. A unit from a newer server is shown by its code.
 */
export function formatReading(value: number, unit: string): string {
  const units = ru.app.vehicles.units;
  switch (unit) {
    case 'km':
      return fill(units.km, { value: formatInteger(value) });
    case 'mi':
      return plural(value, units.mi);
    case 'h':
      return fill(units.h, { value: tenthsFormat.format(scaled(value, 1)) });
    default:
      return `${formatInteger(value)} ${unit}`;
  }
}

const percentFormat = new Intl.NumberFormat(LOCALE, { style: 'percent', maximumFractionDigits: 2 });

/** A percentage, such as a discount, which is held in basis points: «12,5 %» for 1250. */
export function formatPercent(basisPoints: number): string {
  return percentFormat.format(scaled(basisPoints, 4));
}

/** The forms of a phrase for Russian plural categories; `{count}` stands for the number. */
export interface PluralForms {
  /** 1, 21, 31…: «{count} заказ». */
  readonly one: string;
  /** 2–4, 22–24…: «{count} заказа». */
  readonly few: string;
  /** 0, 5–20, 25–30…: «{count} заказов». */
  readonly many: string;
  /** Fractions: «{count} заказа». */
  readonly other: string;
}

const countFormat = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 3 });
const pluralRules = new Intl.PluralRules(LOCALE);

/** The form of FORMS that goes with COUNT, with the number in it. */
export function plural(count: number, forms: PluralForms): string {
  const category = pluralRules.select(count);
  const form =
    category === 'one' || category === 'few' || category === 'many' ? forms[category] : forms.other;
  return form.replaceAll('{count}', countFormat.format(count));
}

const SIZE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;
const sizeFormats = new Map<string, Intl.NumberFormat>();

/**
 * A file's size in the largest unit it fills, counted in 1024s, such as «8,3 кБ» or «1,2 ГБ»:
 * with one decimal under ten units, and none above.
 */
export function formatFileSize(bytes: number): string {
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < SIZE_UNITS.length - 1) {
    value /= 1024;
    index += 1;
  }
  const unit = SIZE_UNITS[index] ?? 'byte';
  const digits = unit !== 'byte' && value < 10 ? 1 : 0;
  const key = `${unit}:${digits}`;
  let format = sizeFormats.get(key);
  if (format === undefined) {
    format = new Intl.NumberFormat(LOCALE, {
      style: 'unit',
      unit,
      unitDisplay: 'short',
      maximumFractionDigits: digits,
    });
    sizeFormats.set(key, format);
  }
  // Kept on one line: Intl puts a plain space before the unit.
  return format.format(value).replace(/[ \u202f]/g, '\u00a0');
}

const offsetFormats = new Map<string, Intl.DateTimeFormat>();

/** How far TIMEZONE is from UTC at a moment, in epoch milliseconds: «GMT+3», «GMT+5:30». */
export function formatUtcOffset(timeZone: string, epochMs: number): string {
  let format = offsetFormats.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat(LOCALE, { timeZone, timeZoneName: 'shortOffset' });
    offsetFormats.set(timeZone, format);
  }
  const offset = format.formatToParts(moment(epochMs)).find(({ type }) => type === 'timeZoneName');
  return offset?.value ?? timeZone;
}

/** TEMPLATE with each `{name}` replaced by VALUES' value for it, such as «Шаг 1 из 3». */
export function fill(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : placeholder,
  );
}

const TIME_STYLES = {
  date: { dateStyle: 'short' },
  time: { timeStyle: 'short' },
  dateTime: { dateStyle: 'short', timeStyle: 'short' },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

const timeFormats = new Map<string, Intl.DateTimeFormat>();

function timeFormat(style: keyof typeof TIME_STYLES, timeZone: string): Intl.DateTimeFormat {
  const id = `${style} ${timeZone}`;
  let format = timeFormats.get(id);
  if (format === undefined) {
    format = new Intl.DateTimeFormat(LOCALE, { ...TIME_STYLES[style], timeZone });
    timeFormats.set(id, format);
  }
  return format;
}

/** A moment, in epoch milliseconds, as a date and time in TIMEZONE: «30.12.2026, 15:17». */
export function formatDateTime(epochMs: number, timeZone: string): string {
  return timeFormat('dateTime', timeZone).format(moment(epochMs));
}

/** The date of a moment in TIMEZONE: «30.12.2026». */
export function formatDate(epochMs: number, timeZone: string): string {
  return timeFormat('date', timeZone).format(moment(epochMs));
}

/** The time of a moment in TIMEZONE: «15:17». */
export function formatTime(epochMs: number, timeZone: string): string {
  return timeFormat('time', timeZone).format(moment(epochMs));
}

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A date without a time, `YYYY-MM-DD`, such as «30.12.2026». No timezone can shift it. */
export function formatCalendarDate(date: string): string {
  const match = CALENDAR_DATE.exec(date);
  if (match === null) throw new RangeError(`Not a YYYY-MM-DD date: ${date}`);
  const [, year = '', month = '', day = ''] = match;
  const time = Date.UTC(Number(year), Number(month) - 1, Number(day));
  // Date.UTC rolls 2026-02-30 over into March, and takes year 0099 for 1999.
  if (new Date(time).toISOString().slice(0, 10) !== date) {
    throw new RangeError(`No such date: ${date}`);
  }
  return timeFormat('date', 'UTC').format(time);
}

function moment(epochMs: number): number {
  if (!Number.isSafeInteger(epochMs)) throw new RangeError(`Not epoch milliseconds: ${epochMs}`);
  return epochMs;
}

/** VALUE, a whole number of 10^-DIGITS units, as a decimal: 1500 and 3 make "1.500". */
function scaled(value: number, digits: number): Decimal {
  if (!Number.isSafeInteger(value)) throw new RangeError(`Not a whole number of units: ${value}`);
  const text = Math.abs(value)
    .toString()
    .padStart(digits + 1, '0');
  return `${value < 0 ? '-' : ''}${text.slice(0, -digits)}.${text.slice(-digits)}` as Decimal;
}
