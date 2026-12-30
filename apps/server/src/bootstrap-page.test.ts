import { ru } from '@motoservice/i18n';
import { describe, expect, it } from 'vitest';
import { bootstrapPage } from './bootstrap-page.ts';

const DATA = {
  caFingerprint: 'AB:CD',
  httpsUrls: ['https://192.168.1.5:8443/'],
};

describe('bootstrapPage', () => {
  it('shows a phone the pairing QR code', () => {
    const html = bootstrapPage({ ...DATA, pairingQr: 'http://192.168.1.5:8088/#v=1' });

    expect(html).toContain(ru.bootstrap.phoneHeading);
    expect(html).toContain(ru.bootstrap.phoneIntro);
    expect(html).toContain('<div class="qr"><svg ');
  });

  it('leaves out the phone part when the server has no LAN address', () => {
    const html = bootstrapPage(DATA);

    expect(html).not.toContain(ru.bootstrap.phoneHeading);
    expect(html).not.toContain('<svg');
  });
});
