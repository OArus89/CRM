import { describe, expect, it } from 'vitest';
import { addressKeyOf, GuessThrottle } from './throttle.ts';

const MINUTE = 60_000;

describe('GuessThrottle', () => {
  it('blocks a key after its failures run out, until the oldest ages out', () => {
    const throttle = new GuessThrottle(3, 15 * MINUTE);
    throttle.begin(['device'], 0);
    throttle.begin(['device'], 1 * MINUTE);
    expect(throttle.blockedFor(['device'], 2 * MINUTE)).toBe(0);

    throttle.begin(['device'], 2 * MINUTE);

    expect(throttle.blockedFor(['device'], 2 * MINUTE)).toBe(13 * MINUTE);
    expect(throttle.blockedFor(['device'], 15 * MINUTE - 1)).toBe(1);
    expect(throttle.blockedFor(['device'], 15 * MINUTE)).toBe(0);
  });

  it('waits for the failure that frees the key, when more than the limit have piled up', () => {
    const throttle = new GuessThrottle(2, 10 * MINUTE);
    for (const at of [0, 1, 2, 3].map((minute) => minute * MINUTE)) throttle.begin(['device'], at);

    // Failures at 0, 1, 2 and 3 minutes: one is left once those at 0, 1 and 2 have aged out.
    expect(throttle.blockedFor(['device'], 3 * MINUTE)).toBe(9 * MINUTE);
  });

  it('counts an attempt from its start, and takes back only a success', () => {
    const throttle = new GuessThrottle(2, MINUTE);
    const first = throttle.begin(['device'], 0);
    throttle.begin(['device'], 1);

    // Two attempts in flight already use up the key, before either outcome is known.
    expect(throttle.blockedFor(['device'], 2)).toBe(MINUTE - 2);

    first.succeeded();
    expect(throttle.blockedFor(['device'], 2)).toBe(0);
    first.succeeded();
    expect(throttle.blockedFor(['device'], 2)).toBe(0);
    throttle.begin(['device'], 3);
    expect(throttle.blockedFor(['device'], 3)).toBe(MINUTE - 2);
  });

  it('counts each key on its own, and blocks when any of those asked about is blocked', () => {
    const throttle = new GuessThrottle(1, MINUTE);

    throttle.begin(['device-a', 'address'], 0);

    expect(throttle.blockedFor(['device-b'], 0)).toBe(0);
    expect(throttle.blockedFor(['device-b', 'address'], 0)).toBe(MINUTE);
  });
});

describe('addressKeyOf', () => {
  it('counts an IPv6 address by its /64, however it is written', () => {
    const sameNetwork = [
      '2001:db8:1:2::7',
      '2001:0db8:0001:0002:a:b:c:d',
      '2001:DB8:1:2:0:0:0:1',
      '2001:db8:1:2::',
      '2001:db8:1:2:a:b:192.0.2.1',
    ];

    expect(new Set(sameNetwork.map(addressKeyOf))).toEqual(new Set(['2001:db8:1:2::/64']));
    expect(addressKeyOf('2001:db8:1:3::7')).toBe('2001:db8:1:3::/64');
    expect(addressKeyOf('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    // Windows names the zone by its number.
    expect(addressKeyOf('fe80::1%16')).toBe('fe80:0:0:0::/64');
    expect(addressKeyOf('64:ff9b::192.0.2.1')).toBe('64:ff9b:0:0::/64');
    expect(addressKeyOf('::1')).toBe('0:0:0:0::/64');
  });

  it('counts an IPv4-mapped address as its IPv4 address, and an IPv4 address as it is', () => {
    expect(addressKeyOf('::ffff:192.168.1.5')).toBe('192.168.1.5');
    expect(addressKeyOf('::FFFF:c0a8:105')).toBe('192.168.1.5');
    expect(addressKeyOf('0:0:0:0:0:ffff:192.168.1.5')).toBe('192.168.1.5');
    expect(addressKeyOf('192.168.1.5')).toBe('192.168.1.5');
  });

  it('leaves what is no address as it is', () => {
    const notAddresses = [
      '',
      'localhost',
      '1:2:3',
      '1::2::3',
      '1:2:3:4:5:6:7:8:9',
      '1:2:3:4:5:6:7::8',
    ];

    for (const text of [...notAddresses, '::ffff:1.2.3.400', 'g::1', ':::']) {
      expect(addressKeyOf(text)).toBe(text);
    }
  });
});
