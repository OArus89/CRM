import { ru } from '@motoservice/i18n';
import { describe, expect, it } from 'vitest';
import { bootstrapPage } from './bootstrap-page.ts';

const DATA = {
  caFingerprint: 'AB:CD',
  httpsUrls: ['https://192.168.1.5:8443/'],
};
const APP = { versionName: '1.4.0-canary.7', sha256: 'abcd'.repeat(16) };

describe('bootstrapPage', () => {
  it('shows a phone the pairing QR code', () => {
    const html = bootstrapPage({ ...DATA, pairingQr: 'http://192.168.1.5:8088/#v=1' });

    expect(html).toContain(ru.bootstrap.phoneHeading);
    expect(html).toContain(ru.bootstrap.phoneIntro);
    expect(html).toContain('<div class="qr"><svg ');
  });

  it('offers the app, with its version and SHA-256, and says the QR code opens this page', () => {
    const html = bootstrapPage({ ...DATA, pairingQr: 'http://192.168.1.5:8088/#v=1', app: APP });

    expect(html).toContain(ru.bootstrap.appIntro);
    expect(html).toContain(ru.bootstrap.appQrHint);
    expect(html).toContain('<a class="button" href="/motoservice.apk" download>');
    expect(html).toContain('<code>1.4.0-canary.7</code>');
    expect(html).toContain(`<code>${'abcd '.repeat(15)}abcd</code>`);
    expect(html).toContain(ru.bootstrap.appChecksumHint);
  });

  it('offers the app without naming a QR code when the server has no LAN address', () => {
    const html = bootstrapPage({ ...DATA, app: APP });

    expect(html).toContain(ru.bootstrap.appIntro);
    expect(html).not.toContain(ru.bootstrap.appQrHint);
    expect(html).not.toContain('<svg');
  });

  it('leaves out the phone part without a LAN address or an app', () => {
    const html = bootstrapPage(DATA);

    expect(html).not.toContain(ru.bootstrap.phoneHeading);
    expect(html).not.toContain('<svg');
  });
});
