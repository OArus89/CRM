/** A date without a time, as the API and the database write it: YYYY-MM-DD (CLAUDE.md, Time). */
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Whether TEXT is a day of the calendar, written YYYY-MM-DD: 2024-02-29 is, and 2026-02-29,
 * 2026-02-30 and 2026-13-01 are not. A schema's pattern and the database's CHECK on it let such
 * dates through, or the CHECK refuses them only as the row is written, so the server checks a date
 * with this before it keeps one: a reading's date, or a work order's due date.
 */
export function isCalendarDate(text: string): boolean {
  const parts = DATE.exec(text);
  if (parts === null) return false;
  const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return days !== undefined && day >= 1 && day <= days;
}
