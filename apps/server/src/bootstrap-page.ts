import { ru } from '@motoservice/i18n';

export type BootstrapPageData = {
  readonly caFingerprint: string;
  readonly httpsUrls: readonly string[];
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

/** The plain-HTTP page a new PC opens first (architecture §7.3): the CA, its fingerprint, links. */
export function bootstrapPage({ caFingerprint, httpsUrls }: BootstrapPageData): string {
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
</style>
</head>
<body>
<main>
<h1>${escapeHtml(text.heading)}</h1>
<p>${escapeHtml(text.intro)}</p>
<p><a class="button" href="/ca.crt" download>${escapeHtml(text.downloadCa)}</a></p>
<p>${escapeHtml(text.fingerprintLabel)}:<br><code>${escapeHtml(caFingerprint).replaceAll(':', ':<wbr>')}</code></p>
<p class="hint">${escapeHtml(text.fingerprintHint)}</p>
<h2>${escapeHtml(text.addressesHeading)}</h2>
<ul>${links}</ul>
</main>
</body>
</html>
`;
}
