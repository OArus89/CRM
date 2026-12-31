// The pairing QR fixtures in test-fixtures/ are what the server writes and the owner's screen
// draws, so the app's tests (parsing, and ML Kit decoding on an emulator) check against the real
// thing. After a change to the format, rewrite them:
// UPDATE_FIXTURES=1 pnpm --filter @motoservice/server test barcode
import { readFileSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { correction, generate } from 'lean-qr';
import { toPngBuffer } from 'lean-qr/extras/node_export';
import { describe, expect, it } from 'vitest';
import { type PairingQr, pairingQrText } from './pairing-qr.ts';

const fixtures = new URL('../../../test-fixtures/', import.meta.url);
const format1 = JSON.parse(readFileSync(new URL('pairing/format-1.json', fixtures), 'utf8')) as {
  cases: { name: string; input: PairingQr; text: string }[];
};
const pngUrl = new URL('barcodes/pairing-qr-format-1.png', fixtures);

describe('pairing QR fixtures', () => {
  it.each(format1.cases)('format 1, $name, is what the server writes', ({ input, text }) => {
    expect(pairingQrText(input)).toBe(text);
  });

  it("pairing-qr-format-1.png is the first one as the owner's screen draws it", () => {
    const [first] = format1.cases;
    if (first === undefined) throw new Error('format-1.json has no cases');
    // The error correction of packages/ui/src/qr.ts. Black on white, 6 px a module, with the quiet
    // zone: as a screen shows it, roughly.
    const code = generate(first.text, { minCorrectionLevel: correction.M });
    const drawn = toPngBuffer(code, {
      on: [0, 0, 0],
      off: [255, 255, 255],
      pad: 4,
      scale: 6,
    });
    if (process.env.UPDATE_FIXTURES === '1') writeFileSync(pngUrl, drawn);

    // Compare pixels, not bytes, which another zlib may compress differently.
    expect(pixels(readFileSync(pngUrl))).toEqual(pixels(drawn));
  });
});

/** The PNG's header and its inflated image data. */
function pixels(bytes: Uint8Array): { header: string; data: Buffer } {
  const png = Buffer.from(bytes);
  let header = '';
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') header = body.toString('hex');
    if (type === 'IDAT') parts.push(body);
    at += 12 + length;
  }
  return { header, data: inflateSync(Buffer.concat(parts)) };
}
