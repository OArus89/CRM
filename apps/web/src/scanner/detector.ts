import { scannedCharacter, type KeyPress } from './keyboard.ts';

/** How to tell a scanner's keystrokes from a person's. A setting, which a workshop may tune. */
export interface ScannerSettings {
  /** The longest pause between two keys of one scan. */
  readonly maxKeyGapMs: number;
  /** The fewest characters in a scan, so that two quick keys are never one. */
  readonly minLength: number;
}

/**
 * USB scanners in keyboard mode type a key every few milliseconds, and people rarely type two
 * keys within 40 ms, let alone six in a row.
 */
export const DEFAULT_SCANNER_SETTINGS: ScannerSettings = { maxKeyGapMs: 40, minLength: 6 };

/** Keys a scanner presses along with others, which neither end a scan nor count in it. */
const MODIFIER_KEYS = new Set(['Shift', 'CapsLock', 'NumLock']);

/**
 * Picks scans out of the page's key presses (architecture §12): a scanner types the whole code
 * within milliseconds, then Enter. Any slower key, a held one, or one that types nothing starts
 * the count again.
 */
export class ScanDetector {
  readonly #settings: ScannerSettings;
  #characters: string[] = [];
  #lastAt = Number.NEGATIVE_INFINITY;
  #continues = false;

  constructor(settings: ScannerSettings) {
    this.#settings = settings;
  }

  /** Whether the last key press went on with a scan: a quick character after another. */
  get continuesScan(): boolean {
    return this.#continues;
  }

  /** Takes every keydown; returns the code when this one is the Enter that ends a scan. */
  press(press: KeyPress): string | undefined {
    this.#continues = false;
    if (MODIFIER_KEYS.has(press.key)) return undefined;
    const quick = press.timeStamp - this.#lastAt <= this.#settings.maxKeyGapMs;
    this.#lastAt = press.timeStamp;
    const typed = quick ? this.#characters : [];
    this.#characters = [];
    if (press.repeat) return undefined;
    if (press.key === 'Enter') {
      return typed.length >= this.#settings.minLength ? typed.join('') : undefined;
    }
    const character = scannedCharacter(press);
    if (character !== undefined) {
      this.#continues = typed.length > 0;
      typed.push(character);
      this.#characters = typed;
    }
    return undefined;
  }
}
