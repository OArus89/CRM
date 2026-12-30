import { correction, generate } from 'lean-qr';
import { describe, expect, it } from 'vitest';
import { qrPath } from './qr.ts';

/** The dark modules PATH covers, as "x,y" without the quiet zone. */
function darkModules(path: string): Set<string> {
  const dark = new Set<string>();
  for (const [, x, y, run] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    for (let step = 0; step < Number(run); step += 1) {
      dark.add(`${Number(x) - 4 + step},${Number(y) - 4}`);
    }
  }
  return dark;
}

describe('qrPath', () => {
  it('draws exactly the dark modules of the code, inside a quiet zone of four', () => {
    const text = 'http://192.168.1.10:8088/#v=1&ca=abcd&p=8443&h=192.168.1.10&c=7KQ4-M2XD';
    const code = generate(text, { minCorrectionLevel: correction.M });
    const expected = new Set<string>();
    for (let y = 0; y < code.size; y += 1) {
      for (let x = 0; x < code.size; x += 1) if (code.get(x, y)) expected.add(`${x},${y}`);
    }

    const { size, path } = qrPath(text);

    expect(size).toBe(code.size + 8);
    expect(darkModules(path)).toEqual(expected);
  });

  it('starts with the top left finder pattern: a run of seven', () => {
    expect(qrPath('MS1:wo:42').path.startsWith('M4 4h7v1h-7z')).toBe(true);
  });
});
