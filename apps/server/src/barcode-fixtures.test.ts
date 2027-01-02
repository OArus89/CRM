// The barcode fixtures in test-fixtures/ are what the app's tests check against: the pairing QR
// code as the server writes it and the owner's screen draws it (parsing, and ML Kit decoding on
// an emulator), and a VIN label as a label printer prints it (ML Kit decoding). After a change to
// the pairing format, or to how a fixture is drawn, rewrite them:
// UPDATE_FIXTURES=1 pnpm --filter @motoservice/server test barcode
import { readFileSync, writeFileSync } from 'node:fs';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { correction, generate } from 'lean-qr';
import { toPngBuffer } from 'lean-qr/extras/node_export';
import { describe, expect, it } from 'vitest';
import { type PairingQr, pairingQrText } from './pairing-qr.ts';

const fixtures = new URL('../../../test-fixtures/', import.meta.url);
const format1 = JSON.parse(readFileSync(new URL('pairing/format-1.json', fixtures), 'utf8')) as {
  cases: { name: string; input: PairingQr; text: string }[];
};
const pngUrl = new URL('barcodes/pairing-qr-format-1.png', fixtures);
const vinLabelUrl = new URL('barcodes/vin-label-code39.png', fixtures);

/**
 * A synthetic VIN with a right check digit, the one docs/modules/vehicles.md scans. The app's
 * BarcodeDecodingTest expects it.
 */
const VIN = 'JH2PC40A0XM000001';

/**
 * A VIN label as a label printer prints one: narrow elements of 6 px and wide ones three times as
 * wide, the most Code 39 allows, bars 360 px tall, and a quiet zone of ten narrow elements all
 * round, as the standard asks.
 */
const VIN_LABEL = { narrow: 6, wide: 18, height: 360, quiet: 60 };

/**
 * Code 39's characters (ISO/IEC 16388): nine elements each, a bar first and then a space and a
 * bar in turn, three of the nine wide; 1 marks a wide one. The standard's table pairs ten patterns
 * of bars, those of 1 to 9 and 0, with four patterns of spaces, a row of ten characters for each;
 * $ / + % have narrow bars and three wide spaces.
 */
const BARS = '10001 01001 11000 00101 10100 01100 00011 10010 01010 00110'.split(' ');
const CODE_39 = new Map<string, string>([
  ...tableRow('1234567890', '0100'),
  ...tableRow('ABCDEFGHIJ', '0010'),
  ...tableRow('KLMNOPQRST', '0001'),
  ...tableRow('UVWXYZ-. *', '1000'),
  ['$', elements('00000', '1110')],
  ['/', elements('00000', '1101')],
  ['+', elements('00000', '1011')],
  ['%', elements('00000', '0111')],
]);

/**
 * Code 39's table (ISO/IEC 16388, Table 1), written out as it stands rather than made the way
 * CODE_39 is: each character's nine elements, a bar first, n narrow and W wide. ZXing's
 * Code39Reader has the same.
 */
const STANDARD_TABLE: Record<string, string> = {
  '0': 'nnnWWnWnn',
  '1': 'WnnWnnnnW',
  '2': 'nnWWnnnnW',
  '3': 'WnWWnnnnn',
  '4': 'nnnWWnnnW',
  '5': 'WnnWWnnnn',
  '6': 'nnWWWnnnn',
  '7': 'nnnWnnWnW',
  '8': 'WnnWnnWnn',
  '9': 'nnWWnnWnn',
  A: 'WnnnnWnnW',
  B: 'nnWnnWnnW',
  C: 'WnWnnWnnn',
  D: 'nnnnWWnnW',
  E: 'WnnnWWnnn',
  F: 'nnWnWWnnn',
  G: 'nnnnnWWnW',
  H: 'WnnnnWWnn',
  I: 'nnWnnWWnn',
  J: 'nnnnWWWnn',
  K: 'WnnnnnnWW',
  L: 'nnWnnnnWW',
  M: 'WnWnnnnWn',
  N: 'nnnnWnnWW',
  O: 'WnnnWnnWn',
  P: 'nnWnWnnWn',
  Q: 'nnnnnnWWW',
  R: 'WnnnnnWWn',
  S: 'nnWnnnWWn',
  T: 'nnnnWnWWn',
  U: 'WWnnnnnnW',
  V: 'nWWnnnnnW',
  W: 'WWWnnnnnn',
  X: 'nWnnWnnnW',
  Y: 'WWnnWnnnn',
  Z: 'nWWnWnnnn',
  '-': 'nWnnnnWnW',
  '.': 'WWnnnnWnn',
  ' ': 'nWWnnnWnn',
  $: 'nWnWnWnnn',
  '/': 'nWnWnnnWn',
  '+': 'nWnnnWnWn',
  '%': 'nnnWnWnWn',
  '*': 'nWnnWnWnn',
};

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

describe('VIN label fixture', () => {
  it('vin-label-code39.png is a VIN in Code 39, as a label printer prints it', () => {
    const { narrow, wide, height, quiet } = VIN_LABEL;
    const drawn = greyPng(barRows(code39(VIN, narrow, wide), height, quiet));
    if (process.env.UPDATE_FIXTURES === '1') writeFileSync(vinLabelUrl, drawn);

    expect(pixels(readFileSync(vinLabelUrl))).toEqual(pixels(drawn));
  });

  it('draws a character between the start and stop characters, a narrow space apart', () => {
    // ISO/IEC 16388, Table 1: * is n W n n W n W n n, and A is W n n n n W n n W.
    const star = [1, 3, 1, 1, 3, 1, 3, 1, 1];
    expect(code39('A', 1, 3)).toEqual([...star, 1, 3, 1, 1, 1, 1, 3, 1, 1, 3, 1, ...star]);
  });

  it("draws all 44 characters as the standard's table has them", () => {
    const drawn = Object.fromEntries(
      [...CODE_39].map(([character, pattern]) => [
        character,
        [...pattern].map((element) => (element === '1' ? 'W' : 'n')).join(''),
      ]),
    );
    expect(Object.keys(STANDARD_TABLE)).toHaveLength(44);
    expect(drawn).toEqual(STANDARD_TABLE);
  });

  it('draws each character as five bars and four spaces, three of them wide', () => {
    expect(
      new Set(CODE_39.values()).size,
      'each of the 44 characters has a pattern of its own',
    ).toBe(44);
    for (const character of '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%') {
      // Start, a space, the character, a space and stop.
      const widths = code39(character, 1, 3);
      expect(widths, character).toHaveLength(29);
      expect(
        widths.slice(10, 19).filter((width) => width === 3),
        character,
      ).toHaveLength(3);
    }
  });

  it('refuses a character Code 39 has none for', () => {
    expect(() => code39('jh2', 1, 3)).toThrow('Code 39 has no "j"');
  });
});

/** A row of Code 39's table: CHARACTERS, each with its pattern of bars and these SPACES. */
function tableRow(characters: string, spaces: string): [string, string][] {
  return [...characters].map((character, index) => [
    character,
    elements(BARS[index] ?? '', spaces),
  ]);
}

/** BARS and SPACES in turn, from a bar. */
function elements(bars: string, spaces: string): string {
  return [...bars].map((bar, index) => bar + (spaces[index] ?? '')).join('');
}

/**
 * TEXT in Code 39, between its start and stop characters, *: the widths of its bars and spaces in
 * turn, from a bar, NARROW or WIDE pixels each, with a narrow space between characters. No check
 * character, which VIN labels go without.
 */
function code39(text: string, narrow: number, wide: number): number[] {
  const widths: number[] = [];
  for (const character of `*${text}*`) {
    const pattern = CODE_39.get(character);
    if (pattern === undefined) throw new Error(`Code 39 has no ${JSON.stringify(character)}`);
    if (widths.length > 0) widths.push(narrow);
    for (const element of pattern) widths.push(element === '1' ? wide : narrow);
  }
  return widths;
}

const BLACK = 0;
const WHITE = 255;

/**
 * The rows of a linear barcode whose bars and spaces in turn are WIDTHS pixels wide, black on
 * white: bars HEIGHT pixels tall, with a margin of QUIET pixels all round.
 */
function barRows(widths: number[], height: number, quiet: number): Uint8Array[] {
  const margin = Array<number>(quiet).fill(WHITE);
  const bars = widths.flatMap((width, index) =>
    Array<number>(width).fill(index % 2 === 0 ? BLACK : WHITE),
  );
  const row = Uint8Array.from([...margin, ...bars, ...margin]);
  const blank = new Uint8Array(row.length).fill(WHITE);
  return [
    ...Array<Uint8Array>(quiet).fill(blank),
    ...Array<Uint8Array>(height).fill(row),
    ...Array<Uint8Array>(quiet).fill(blank),
  ];
}

/** An 8-bit greyscale PNG of ROWS of grey levels, all of one length. */
function greyPng(rows: Uint8Array[]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(rows[0]?.length ?? 0, 0);
  header.writeUInt32BE(rows.length, 4);
  // 8 bits a pixel, greyscale, deflate, the adaptive filters, no interlacing.
  header.set([8, 0, 0, 0, 0], 8);
  // Each row starts with its filter: 0, none.
  const data = Buffer.concat(rows.flatMap((row) => [Buffer.of(0), row]));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(data)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A PNG chunk: its length, type, BODY and the CRC of its type and body. */
function chunk(type: string, body: Buffer): Buffer {
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

/** The PNG's header and its inflated image data, once the CRC of each chunk checks out. */
function pixels(bytes: Uint8Array): { header: string; data: Buffer } {
  const png = Buffer.from(bytes);
  let header = '';
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (crc32(png.subarray(at + 4, at + 8 + length)) !== png.readUInt32BE(at + 8 + length)) {
      throw new Error(`The CRC of the PNG's ${type} chunk is wrong`);
    }
    if (type === 'IHDR') header = body.toString('hex');
    if (type === 'IDAT') parts.push(body);
    at += 12 + length;
  }
  return { header, data: inflateSync(Buffer.concat(parts)) };
}
