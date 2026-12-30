import { correction, generate } from 'lean-qr';

/** The quiet zone a QR code needs around it, in modules. */
const QUIET_ZONE = 4;

/**
 * TEXT as a QR code, drawn as one SVG path: SIZE is its width in modules, quiet zone included,
 * and PATH covers its dark modules, a row's run of them at a time. The error correction suits a
 * phone camera reading a screen or a print.
 */
export function qrPath(text: string): { readonly size: number; readonly path: string } {
  const code = generate(text, { minCorrectionLevel: correction.M });
  let path = '';
  for (let y = 0; y < code.size; y += 1) {
    let x = 0;
    while (x < code.size) {
      if (!code.get(x, y)) {
        x += 1;
        continue;
      }
      const start = x;
      while (x < code.size && code.get(x, y)) x += 1;
      path += `M${start + QUIET_ZONE} ${y + QUIET_ZONE}h${x - start}v1h-${x - start}z`;
    }
  }
  return { size: code.size + 2 * QUIET_ZONE, path };
}
