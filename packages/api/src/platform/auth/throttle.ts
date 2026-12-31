/**
 * Slows down guessing (architecture §10, Login is rate-limited): of passwords at sign-in, of the
 * setup code and of pairing codes. After LIMIT failed attempts within WINDOW_MS for a key, such as
 * a device or an address (addressKeyOf), the key is refused until the oldest of them is WINDOW_MS
 * old. An attempt counts as failed from its start until it succeeds, so that attempts made all at
 * once can't get past the limit while they are checked. A success takes back only its own attempt, so that a valid account
 * can't cover for guesses at others. The count lives in memory: a restart forgets it.
 */
export class GuessThrottle {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #failures = new Map<string, number[]>();

  constructor(limit: number, windowMs: number) {
    this.#limit = limit;
    this.#windowMs = windowMs;
  }

  /** How long until none of KEYS has used up its failures: 0 if none has now. */
  blockedFor(keys: readonly string[], now: number): number {
    let longest = 0;
    for (const key of keys) {
      const recent = this.#recent(key, now);
      // The failure that has to age out for the key to have one left.
      const pivot = recent[recent.length - this.#limit];
      if (pivot !== undefined) longest = Math.max(longest, pivot + this.#windowMs - now);
    }
    return longest;
  }

  /**
   * Counts an attempt against each of KEYS as failed, before its outcome is known. Call
   * `succeeded` on the result if it turns out to succeed.
   */
  begin(keys: readonly string[], now: number): { succeeded: () => void } {
    // Forget keys whose failures have all aged out, so that the map doesn't grow without end.
    for (const [key] of this.#failures) {
      if (this.#recent(key, now).length === 0) this.#failures.delete(key);
    }
    for (const key of keys) this.#failures.set(key, [...this.#recent(key, now), now]);
    return {
      succeeded: () => {
        for (const key of keys) {
          const failures = this.#failures.get(key) ?? [];
          const own = failures.lastIndexOf(now);
          if (own >= 0) failures.splice(own, 1);
        }
      },
    };
  }

  #recent(key: string, now: number): number[] {
    return (this.#failures.get(key) ?? []).filter((at) => now - at < this.#windowMs);
  }
}

/**
 * What an address's guesses count against (#60): an IPv6 address counts by its /64, from which a
 * client can take any address at will (privacy extensions do it by themselves), and an IPv4-mapped
 * one (`::ffff:a.b.c.d`) as its IPv4 address, as the client would count over IPv4. Anything else,
 * such as an IPv4 address, counts as it is. A zone (`%eth0`) is left out.
 */
export function addressKeyOf(ip: string): string {
  const [address = ip] = ip.split('%');
  const groups = ipv6Groups(address);
  if (groups === undefined) return ip;
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const [high = 0, low = 0] = groups.slice(6);
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':')}::/64`;
}

const EMBEDDED_IPV4 = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const GROUP = /^[0-9a-f]{1,4}$/;

/** The eight 16-bit groups of the IPv6 ADDRESS, or undefined if it isn't one. */
function ipv6Groups(address: string): number[] | undefined {
  const text = withoutEmbeddedIpv4(address.toLowerCase());
  if (text === undefined || !text.includes(':')) return undefined;
  const [head = '', tail, ...more] = text.split('::');
  if (more.length > 0) return undefined;
  const front = head === '' ? [] : head.split(':');
  const back = tail === undefined || tail === '' ? [] : tail.split(':');
  const zeros = 8 - front.length - back.length;
  // Without "::" the address names all eight groups; "::" stands for at least one.
  if (tail === undefined ? zeros !== 0 : zeros < 1) return undefined;
  const groups = [...front, ...Array<string>(tail === undefined ? 0 : zeros).fill('0'), ...back];
  if (!groups.every((group) => GROUP.test(group))) return undefined;
  return groups.map((group) => Number.parseInt(group, 16));
}

/** ADDRESS with an IPv4 address in its last 32 bits (as in `64:ff9b::192.0.2.1`) as two groups. */
function withoutEmbeddedIpv4(address: string): string | undefined {
  const match = EMBEDDED_IPV4.exec(address);
  if (match === null) return address;
  const [, prefix = '', ...parts] = match;
  const [a = 0, b = 0, c = 0, d = 0] = parts.map(Number);
  if ([a, b, c, d].some((byte) => byte > 255)) return undefined;
  return `${prefix}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
}
