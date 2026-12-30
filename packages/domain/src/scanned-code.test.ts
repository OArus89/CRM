import { describe, expect, it } from 'vitest';
import { classifyScannedCode } from './scanned-code.ts';

describe('classifyScannedCode', () => {
  it('reads a workshop label as its type and id', () => {
    expect(classifyScannedCode('MS1:work_order:01JH8ZQ4')).toEqual({
      kind: 'workshop_label',
      type: 'work_order',
      id: '01JH8ZQ4',
    });
  });

  it('ignores the whitespace a scanner may add around a code', () => {
    expect(classifyScannedCode(' MS1:loc:A-12\n')).toEqual({
      kind: 'workshop_label',
      type: 'loc',
      id: 'A-12',
    });
  });

  it('reads a workshop label whatever the case its letters arrive in', () => {
    // A scanner that makes up for Caps Lock, while the PC's Caps Lock is on.
    expect(classifyScannedCode('ms1:WORK_ORDER:01jh8zq4')).toEqual({
      kind: 'workshop_label',
      type: 'work_order',
      id: '01jh8zq4',
    });
    expect(classifyScannedCode('Ms1:Loc:a-12')).toEqual({
      kind: 'workshop_label',
      type: 'loc',
      id: 'a-12',
    });
  });

  it.each(['MS1:work_order:', 'MS1::7', 'MS1:1st:7', 'MS1:loc:7:8', 'MS2:loc:7', 'MS1:loc:7 8'])(
    'takes %j, which is no workshop label, for a barcode',
    (text) => {
      expect(classifyScannedCode(text).kind).toBe('barcode');
    },
  );

  it('reads a VIN, in capitals whatever case it came in', () => {
    expect(classifyScannedCode('jh2sc5900fk100123')).toEqual({
      kind: 'vin',
      vin: 'JH2SC5900FK100123',
    });
  });

  it.each([
    ['too short', 'JH2SC5900FK10012'],
    ['too long', 'JH2SC5900FK1001234'],
    ['with an O', 'JH2SC5900FK1O0123'],
    ['with an I', 'JH2SC5900FK1I0123'],
    ['with a Q', 'JH2SC5900FK1Q0123'],
  ])('takes a VIN-like code %s for a barcode', (_case, text) => {
    expect(classifyScannedCode(text)).toEqual({ kind: 'barcode', code: text });
  });

  it('takes anything else for a barcode, as it was read', () => {
    expect(classifyScannedCode('4607001234567')).toEqual({
      kind: 'barcode',
      code: '4607001234567',
    });
  });
});
