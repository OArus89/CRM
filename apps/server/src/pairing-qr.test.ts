import { describe, expect, it } from 'vitest';
import { PAIRING_QR_VERSION, pairingQrText, qrSvg } from './pairing-qr.ts';

const FINGERPRINT =
  '08:FE:E1:18:C1:39:AD:DA:66:A4:79:39:B2:61:29:71:CB:9B:8E:BE:E7:18:27:7B:BD:BF:1E:FB:CC:E7:1B:F1';

function fragmentOf(text: string): URLSearchParams {
  return new URLSearchParams(new URL(text).hash.slice(1));
}

describe('pairingQrText', () => {
  it('links to the bootstrap page, with what the app needs in the fragment', () => {
    const text = pairingQrText({
      hosts: ['192.168.1.236', 'shop.local'],
      httpsPort: 8443,
      bootstrapPort: 8088,
      caFingerprint: FINGERPRINT,
    });

    const url = new URL(text);
    expect(`${url.origin}${url.pathname}${url.search}`).toBe('http://192.168.1.236:8088/');
    const fragment = fragmentOf(text);
    expect([...fragment.keys()]).toEqual(['v', 'ca', 'p', 'h', 'h']);
    expect(fragment.get('v')).toBe(String(PAIRING_QR_VERSION));
    expect(fragment.get('ca')).toBe(FINGERPRINT.replaceAll(':', '').toLowerCase());
    expect(fragment.get('p')).toBe('8443');
    expect(fragment.getAll('h')).toEqual(['192.168.1.236', 'shop.local']);
  });

  it('puts an IPv6 address in brackets in the link, and as it is in the fragment', () => {
    const text = pairingQrText({
      hosts: ['fd00::5'],
      httpsPort: 9443,
      bootstrapPort: 9088,
      caFingerprint: FINGERPRINT,
    });

    expect(text.startsWith('http://[fd00::5]:9088/#')).toBe(true);
    expect(fragmentOf(text).getAll('h')).toEqual(['fd00::5']);
  });

  it('carries the pairing code when there is one', () => {
    const text = pairingQrText({
      hosts: ['10.0.0.2'],
      httpsPort: 8443,
      bootstrapPort: 8088,
      caFingerprint: FINGERPRINT,
      code: 'K7Q2-M9XD',
    });

    expect(fragmentOf(text).get('c')).toBe('K7Q2-M9XD');
  });

  // pairingHosts names at most three addresses and the mDNS name. Version 15 is 77 modules a
  // side: about 1 mm each on a PC screen, which any phone camera reads.
  it('stays easy to scan with the most a server puts in it', () => {
    const ipv6 = (last: string) => `fd12:3456:789a:bcde:f012:3456:789a:${last}`;
    const text = pairingQrText({
      hosts: [ipv6('0001'), ipv6('0002'), ipv6('0003'), `${'w'.repeat(63)}.local`],
      httpsPort: 65535,
      bootstrapPort: 65535,
      caFingerprint: FINGERPRINT,
      code: 'K7Q2-M9XD',
    });

    const side = Number(/viewBox="-4 -4 (\d+)/.exec(qrSvg(text))?.[1]) - 8;
    expect(side).toBeLessThanOrEqual(77);
  });
});

describe('qrSvg', () => {
  it('draws black modules on white, with a quiet zone', () => {
    const svg = qrSvg('MS1:wo:1');

    expect(svg.startsWith('<svg ')).toBe(true);
    expect(svg).toContain('viewBox="-4 -4 ');
    expect(svg).toContain('fill="#fff"');
    expect(svg).toContain('<path');
  });
});
