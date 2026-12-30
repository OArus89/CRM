/**
 * What a scanned code looks like, before anything is looked up (architecture §11, Scan
 * resolution): a workshop label names one record, a VIN may match vehicles, and anything else may
 * be a product barcode.
 */
export type ScannedCode =
  | { readonly kind: 'workshop_label'; readonly type: string; readonly id: string }
  | { readonly kind: 'vin'; readonly vin: string }
  | { readonly kind: 'barcode'; readonly code: string };

/**
 * A workshop label (architecture §14, Workshop labels): `MS1:<type>:<id>`, never a URL. It is
 * read whatever the case of its letters, since a USB scanner may turn their case around (see
 * classifyScannedCode).
 */
const WORKSHOP_LABEL = /^MS1:([a-z][a-z0-9_]{0,31}):([a-z0-9_-]{1,64})$/i;

/** 17 characters, digits and Latin capitals without I, O and Q (spec §10.2). */
const VIN = /^[A-HJ-NPR-Z0-9]{17}$/;

/**
 * Sorts TEXT, as a scanner read it, into a workshop label, a VIN or a barcode.
 *
 * Letters may arrive in either case: a USB scanner set to make up for Caps Lock turns their case
 * around while the PC's Caps Lock is on, and people type a VIN in lowercase. So a label's type
 * comes back in lowercase and a VIN in capitals. A label's id comes back as it was read, for the
 * lookup to match regardless of case (architecture §14).
 *
 * A wrong VIN check digit doesn't matter here: it is mandatory only for North American VINs.
 */
export function classifyScannedCode(text: string): ScannedCode {
  const code = text.trim();
  const label = WORKSHOP_LABEL.exec(code);
  if (label?.[1] !== undefined && label[2] !== undefined) {
    return { kind: 'workshop_label', type: label[1].toLowerCase(), id: label[2] };
  }
  const vin = code.toUpperCase();
  if (VIN.test(vin)) return { kind: 'vin', vin };
  return { kind: 'barcode', code };
}
