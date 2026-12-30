import { ru } from '@motoservice/i18n';
import { qrSvg } from './pairing-qr.ts';

export type BootstrapPageData = {
  readonly caFingerprint: string;
  readonly httpsUrls: readonly string[];
  /** The text of the pairing QR code for phones, or undefined when the server has no LAN address. */
  readonly pairingQr?: string | undefined;
  /** The APK the page offers for a phone's first install, if the release carries one. */
  readonly app?: { readonly versionName: string; readonly sha256: string } | undefined;
};

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/**
 * The plain-HTTP page a new device opens first: for a PC, the CA, its fingerprint and the links
 * (architecture §7.3); for a phone, the pairing QR code (§7.4).
 */
export function bootstrapPage({
  caFingerprint,
  httpsUrls,
  pairingQr,
  app,
}: BootstrapPageData): string {
  const text = ru.bootstrap;
  const links = httpsUrls
    .map((url) => `<li><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></li>`)
    .join('');
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(text.pageTitle)}</title>
<style>
/* The colours of packages/ui/src/theme.css; this page can't load the web client's CSS. */
body { margin: 0; background: #111113; color: #ededef; font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 40rem; margin: 0 auto; padding: 2rem 1rem; }
a { color: #ff6b6b; }
.button { display: inline-block; padding: 0.75rem 1.25rem; border-radius: 0.5rem; background: #d32f2f; color: #fff; text-decoration: none; }
code { font-size: 0.9rem; overflow-wrap: anywhere; }
.hint { color: #9d9da6; }
.qr svg { display: block; width: 20rem; max-width: 100%; height: auto; border-radius: 0.5rem; shape-rendering: crispEdges; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(text.heading)}</h1>
<h2>${escapeHtml(text.computerHeading)}</h2>
<p>${escapeHtml(text.intro)}</p>
<p><a class="button" href="/ca.crt" download>${escapeHtml(text.downloadCa)}</a></p>
<p>${escapeHtml(text.fingerprintLabel)}:<br><code>${escapeHtml(caFingerprint).replaceAll(':', ':<wbr>')}</code></p>
<p class="hint">${escapeHtml(text.fingerprintHint)}</p>
<h2>${escapeHtml(text.addressesHeading)}</h2>
<ul>${links}</ul>
${pairingQr === undefined && app === undefined ? '' : phoneSection(pairingQr, app)}</main>
</body>
</html>
`;
}

/**
 * The part of the page for a phone: the app to install (architecture §7.4, step 1), with its
 * SHA-256 in groups of four, then the pairing QR code, which the app scans. This page comes over
 * plain HTTP, so the SHA-256 to trust is the one the web client shows over HTTPS. The pairing QR code
 * is a link to this page (pairing-qr.ts), so a phone without the app opens the page with its camera.
 */
function phoneSection(pairingQr: string | undefined, app: BootstrapPageData['app']): string {
  const text = ru.bootstrap;
  const install =
    app === undefined
      ? ''
      : `<p>${escapeHtml(text.appIntro)}</p>
${pairingQr === undefined ? '' : `<p>${escapeHtml(text.appQrHint)}</p>\n`}<p><a class="button" href="/motoservice.apk" download>${escapeHtml(text.downloadApp)}</a></p>
<p>${escapeHtml(text.appVersionLabel)}: <code>${escapeHtml(app.versionName)}</code><br>
${escapeHtml(text.appChecksumLabel)}:<br><code>${escapeHtml(app.sha256.replace(/(.{4})(?!$)/g, '$1 '))}</code></p>
<p class="hint">${escapeHtml(text.appChecksumHint)}</p>
`;
  const pairing =
    pairingQr === undefined
      ? ''
      : `<p>${escapeHtml(text.phoneIntro)}</p>
<div class="qr">${qrSvg(pairingQr)}</div>
`;
  return `<h2>${escapeHtml(text.phoneHeading)}</h2>
${install}${pairing}`;
}
