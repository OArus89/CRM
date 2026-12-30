import { randomBytes } from 'node:crypto';

/** UUIDv7 holds its time in 48 bits. */
const TIME_LIMIT = 2 ** 48;

/** The time and counter of the last ID made, so that the next one sorts after it. */
let lastMs = 0;
let lastCounter = 0;

/**
 * A new ID for a primary key (architecture §9): a UUIDv7 (RFC 9562) as text, ordered by time,
 * which keeps rows in insertion order and stays unique if workshops' databases are ever merged.
 * Within a millisecond, a 12-bit counter keeps the IDs this process makes in order, and a clock
 * that goes back doesn't take them back with it.
 */
export function newId(now: number = Date.now()): string {
  // Checked before it can become the last time: one bad time would otherwise spoil every later ID.
  if (!Number.isSafeInteger(now) || now < 0 || now >= TIME_LIMIT) {
    throw new RangeError(`An ID's time is in epoch milliseconds, which ${now} is not`);
  }
  const bytes = randomBytes(16);
  let ms = Math.max(now, lastMs);
  let counter = lastCounter + 1;
  if (ms !== lastMs || counter > 0xfff) {
    if (ms === lastMs) ms += 1;
    // A random start in the lower half leaves room to count up within the millisecond.
    counter = bytes.readUInt16BE(6) & 0x7ff;
  }
  lastMs = ms;
  lastCounter = counter;
  bytes.writeUIntBE(ms, 0, 6);
  bytes.writeUInt16BE(0x7000 | counter, 6);
  bytes.writeUInt8(0x80 | (bytes.readUInt8(8) & 0x3f), 8);
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
