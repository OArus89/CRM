import { ru } from '@motoservice/i18n';
import { describe, expect, it } from 'vitest';
import { bootstrapPage } from './bootstrap-page.ts';

const DATA = {
  caFingerprint: 'AB:CD',
  httpsUrls: ['https://192.168.1.5:8443/'],
};
const APP = { versionName: '1.4.0-canary.7', sha256: 'abcd'.repeat(16) };

describe('bootstrapPage', () => {
  it('offers the app, with its version and SHA-256, and says where its camera opens this page', () => {
    const html = bootstrapPage({ ...DATA, app: APP });

    expect(html).toContain(ru.bootstrap.phoneHeading);
    expect(html).toContain(ru.bootstrap.appIntro);
    expect(html).toContain(ru.bootstrap.appQrHint);
    expect(html).toContain('<a class="button" href="/motoservice.apk" download>');
    expect(html).toContain('<code>1.4.0-canary.7</code>');
    expect(html).toContain(`<code>${'abcd '.repeat(15)}abcd</code>`);
    expect(html).toContain(ru.bootstrap.appChecksumHint);
    expect(html).not.toContain(ru.bootstrap.appMissing);
  });

  // Over plain HTTP, whoever controls the LAN could swap in their own CA (#32).
  it('shows no pairing QR code, and sends a phone to the owner for one', () => {
    const html = bootstrapPage({ ...DATA, app: APP });

    expect(html).toContain(ru.bootstrap.phoneIntro);
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('#v=');
  });

  it('says where to pair a phone even when the release carries no app', () => {
    const html = bootstrapPage(DATA);

    expect(html).toContain(ru.bootstrap.phoneIntro);
    expect(html).not.toContain(ru.bootstrap.appIntro);
    expect(html).toContain(ru.bootstrap.appMissing);
    expect(html).not.toContain('motoservice.apk');
  });
});
