import { describe, expect, it } from 'vitest';
import { SignInThrottle } from './throttle.ts';

const MINUTE = 60_000;

describe('SignInThrottle', () => {
  it('blocks a key after its failures run out, until the oldest ages out', () => {
    const throttle = new SignInThrottle(3, 15 * MINUTE);
    throttle.fail(['device'], 0);
    throttle.fail(['device'], 1 * MINUTE);
    expect(throttle.blockedFor(['device'], 2 * MINUTE)).toBe(0);

    throttle.fail(['device'], 2 * MINUTE);

    expect(throttle.blockedFor(['device'], 2 * MINUTE)).toBe(13 * MINUTE);
    expect(throttle.blockedFor(['device'], 15 * MINUTE - 1)).toBe(1);
    expect(throttle.blockedFor(['device'], 15 * MINUTE)).toBe(0);
  });

  it('waits for the failure that frees the key, when more than the limit have piled up', () => {
    const throttle = new SignInThrottle(2, 10 * MINUTE);
    for (const at of [0, 1, 2, 3].map((minute) => minute * MINUTE)) throttle.fail(['device'], at);

    // Failures at 0, 1, 2 and 3 minutes: one is left once those at 0, 1 and 2 have aged out.
    expect(throttle.blockedFor(['device'], 3 * MINUTE)).toBe(9 * MINUTE);
  });

  it('counts each key on its own, and blocks when any of those asked about is blocked', () => {
    const throttle = new SignInThrottle(1, MINUTE);

    throttle.fail(['device-a', 'address'], 0);

    expect(throttle.blockedFor(['device-b'], 0)).toBe(0);
    expect(throttle.blockedFor(['device-b', 'address'], 0)).toBe(MINUTE);
  });
});
