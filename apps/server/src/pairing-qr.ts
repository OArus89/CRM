import { type Bitmap2D, correction, generate } from 'lean-qr';
import { toSvgSource } from 'lean-qr/extras/svg';
import { urlHost } from './server-names.ts';

/** The version of the pairing QR code's format (architecture §7.4). */
export const PAIRING_QR_VERSION = 1;

export type PairingQr = {
  /** Where the app may reach the HTTPS server, the preferred address first. */
  readonly hosts: readonly [string, ...string[]];
  readonly httpsPort: number;
  /** The port of the plain-HTTP bootstrap page, where a phone's camera app leads. */
  readonly bootstrapPort: number;
  /** The SHA-256 fingerprint of the workshop CA certificate, as hex pairs joined by colons. */
  readonly caFingerprint: string;
  /**
   * The one-time pairing code, in the owner's QR code (architecture §7.4). The bootstrap page's QR
   * code has none: with it, pairing only pins the CA, until it leaves the page (#32).
   */
  readonly code?: string | undefined;
};

/**
 * The text of the pairing QR code (architecture §7.4): a link to the bootstrap page, with what the
 * app needs to pair in its fragment. A phone's camera app opens the link in the browser, where the
 * page offers the app. The app's own scanner reads the fragment, which a browser never sends to
 * the server.
 */
export function pairingQrText(qr: PairingQr): string {
  const fragment = new URLSearchParams({
    v: String(PAIRING_QR_VERSION),
    ca: qr.caFingerprint.replaceAll(':', '').toLowerCase(),
    p: String(qr.httpsPort),
  });
  for (const host of qr.hosts) fragment.append('h', host);
  if (qr.code !== undefined) fragment.set('c', qr.code);
  return `http://${urlHost(qr.hosts[0])}:${qr.bootstrapPort}/#${fragment.toString()}`;
}

/** TEXT as a QR code, with the error correction a phone camera on a screen needs. */
export function qrCode(text: string): Bitmap2D {
  return generate(text, { minCorrectionLevel: correction.M });
}

/** TEXT as an SVG QR code to put in a page: black on white, with the quiet zone it needs. */
export function qrSvg(text: string): string {
  return toSvgSource(qrCode(text), {
    on: '#000',
    off: '#fff',
    pad: 4,
    xmlDeclaration: false,
  });
}
