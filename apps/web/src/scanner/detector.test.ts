import { describe, expect, it } from 'vitest';
import { DEFAULT_SCANNER_SETTINGS, ScanDetector, type ScannerSettings } from './detector.ts';
import type { KeyPress } from './keyboard.ts';

const CODE = 'MS1:wo:0194b3a0';

/** Where each character of CODE is on a US keyboard, and whether it takes Shift. */
const US_PLACES: Readonly<Record<string, readonly [string, boolean]>> = {
  ':': ['Semicolon', true],
  ' ': ['Space', false],
  A: ['KeyA', true],
  B: ['KeyB', true],
  ...Object.fromEntries(
    Array.from('0123456789', (digit) => [digit, [`Digit${digit}`, false] as const]),
  ),
  ...Object.fromEntries(
    Array.from('abmosw', (letter) => [letter, [`Key${letter.toUpperCase()}`, false] as const]),
  ),
  M: ['KeyM', true],
  S: ['KeyS', true],
};

/** What the same keys type with the Russian layout on, written as escapes to keep code ASCII. */
const RUSSIAN_KEYS: Readonly<Record<string, string>> = {
  ':': '\u0416',
  M: '\u042C',
  S: '\u042B',
  a: '\u0444',
  b: '\u0438',
  o: '\u0449',
  w: '\u0446',
};

interface Typing {
  /** Milliseconds between keys. */
  readonly gap: number;
  readonly layout?: 'us' | 'ru';
  /** Holds Shift down around each shifted key, as scanners do. */
  readonly shiftPresses?: boolean;
}

let clock = 0;

/** The keydowns of TEXT and an Enter, as a scanner or a person types them. */
function keydowns(text: string, { gap, layout = 'us', shiftPresses = false }: Typing): KeyPress[] {
  clock += 10_000;
  const press = (key: string, code: string, shiftKey = false): KeyPress => ({
    key,
    code,
    shiftKey,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    repeat: false,
    timeStamp: (clock += gap),
  });
  const presses = Array.from(text).flatMap((character) => {
    const [code, shift] = US_PLACES[character] ?? ['', false];
    const key = layout === 'ru' ? (RUSSIAN_KEYS[character] ?? character) : character;
    return shift && shiftPresses
      ? [press('Shift', 'ShiftLeft', true), press(key, code, true)]
      : [press(key, code, shift)];
  });
  return [...presses, press('Enter', 'Enter')];
}

/** The codes the detector reads from PRESSES. */
function scans(presses: KeyPress[], settings: ScannerSettings = DEFAULT_SCANNER_SETTINGS) {
  const detector = new ScanDetector(settings);
  return presses.map((press) => detector.press(press)).filter((code) => code !== undefined);
}

describe('ScanDetector', () => {
  it('reads a code typed within milliseconds and ended by Enter', () => {
    expect(scans(keydowns(CODE, { gap: 5 }))).toEqual([CODE]);
    expect(scans(keydowns(CODE, { gap: 5, shiftPresses: true }))).toEqual([CODE]);
  });

  it('reads the keys the scanner pressed when the PC is on the Russian layout', () => {
    expect(scans(keydowns(CODE, { gap: 5, layout: 'ru' }))).toEqual([CODE]);
  });

  it('leaves typing at a person’s pace alone', () => {
    expect(scans(keydowns(CODE, { gap: 120 }))).toEqual([]);
    expect(scans(keydowns(CODE, { gap: DEFAULT_SCANNER_SETTINGS.maxKeyGapMs + 1 }))).toEqual([]);
  });

  it('takes no quick pair of keys, held key or interrupted burst for a scan', () => {
    expect(scans(keydowns('0194', { gap: 5 }))).toEqual([]);

    const held = keydowns('aaaaaaaa', { gap: 5 }).map((press, index) =>
      index > 0 && press.key === 'a' ? { ...press, repeat: true } : press,
    );
    expect(scans(held)).toEqual([]);

    const paused = keydowns('0194b3a0', { gap: 5 }).map((press, index) =>
      index >= 4 ? { ...press, timeStamp: press.timeStamp + 500 } : press,
    );
    expect(scans(paused)).toEqual([]);
  });

  it('counts again after a key that types nothing', () => {
    const withControl = keydowns(CODE, { gap: 5 }).map((press, index) =>
      index === 3 ? { ...press, ctrlKey: true } : press,
    );

    expect(scans(withControl)).toEqual([CODE.slice(4)]);
  });

  it('tells which keys go on with a scan, so that they can be kept from the page', () => {
    const detector = new ScanDetector(DEFAULT_SCANNER_SETTINGS);
    const going = keydowns('AB 1', { gap: 5 }).map((press) => {
      detector.press(press);
      return detector.continuesScan;
    });
    const slow = new ScanDetector(DEFAULT_SCANNER_SETTINGS);
    const typed = keydowns('AB', { gap: 120 }).map((press) => {
      slow.press(press);
      return slow.continuesScan;
    });

    // The first key, then B, space and 1 going on with it, then the Enter that ends it.
    expect(going).toEqual([false, true, true, true, false]);
    expect(typed).toEqual([false, false, false]);
  });

  it('goes by its settings', () => {
    const slowScanner = { maxKeyGapMs: 100, minLength: 3 };

    expect(scans(keydowns('0194', { gap: 80 }), slowScanner)).toEqual(['0194']);
    expect(scans(keydowns('01', { gap: 5 }), slowScanner)).toEqual([]);
  });
});
