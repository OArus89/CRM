/**
 * What a scanned code looks like, before anything is looked up (architecture §11, Scan
 * resolution): a workshop label names one record, a VIN may match vehicles, and anything else may
 * be a product barcode.
 */
export type ScannedCode =
  | { readonly kind: 'workshop_label'; readonly type: string; readonly id: string }
  | { readonly kind: 'vin'; readonly vin: string }
  | { readonly kind: 'barcode'; readonly code: string };

/** A workshop label (architecture §13, Workshop labels): `MS1:<type>:<id>`, never a URL. */
const WORKSHOP_LABEL = /^MS1:([a-z][a-z0-9_]{0,31}):([A-Za-z0-9_-]{1,64})$/;

/** 17 characters, digits and Latin capitals without I, O and Q (spec §10.2). */
const VIN = /^[A-HJ-NPR-Z0-9]{17}$/;

/**
 * Sorts TEXT, as a scanner read it, into a workshop label, a VIN or a barcode. A VIN is accepted
 * in lowercase too, as people type one, and comes back in capitals. A wrong VIN check digit
 * doesn't matter here: it is mandatory only for North American VINs.
 */
export function classifyScannedCode(text: string): ScannedCode {
  const code = text.trim();
  const label = WORKSHOP_LABEL.exec(code);
  if (label?.[1] !== undefined && label[2] !== undefined) {
    return { kind: 'workshop_label', type: label[1], id: label[2] };
  }
  const vin = code.toUpperCase();
  if (VIN.test(vin)) return { kind: 'vin', vin };
  return { kind: 'barcode', code };
}
