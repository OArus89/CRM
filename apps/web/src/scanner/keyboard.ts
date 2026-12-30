/** What the scanner needs of a keydown; a KeyboardEvent has it all. */
export interface KeyPress {
  readonly key: string;
  readonly code: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly repeat: boolean;
  readonly timeStamp: number;
}

const SYMBOL_KEYS: Readonly<Record<string, string>> = {
  Backquote: '`~',
  Digit1: '1!',
  Digit2: '2@',
  Digit3: '3#',
  Digit4: '4$',
  Digit5: '5%',
  Digit6: '6^',
  Digit7: '7&',
  Digit8: '8*',
  Digit9: '9(',
  Digit0: '0)',
  Minus: '-_',
  Equal: '=+',
  BracketLeft: '[{',
  BracketRight: ']}',
  Backslash: '\\|',
  Semicolon: ';:',
  Quote: `'"`,
  Comma: ',<',
  Period: '.>',
  Slash: '/?',
  Space: '  ',
  NumpadDecimal: '..',
  NumpadAdd: '++',
  NumpadSubtract: '--',
  NumpadMultiply: '**',
  NumpadDivide: '//',
};

/**
 * The characters of a US keyboard by KeyboardEvent.code: unshifted, then shifted. A USB scanner
 * types as a US keyboard does, whatever layout the PC is set to. With the Russian layout on, a
 * scanned MS1:… arrives in event.key as Cyrillic, and only event.code still names the keys the
 * scanner pressed.
 */
const US_KEYS: ReadonlyMap<string, string> = new Map([
  ...Object.entries(SYMBOL_KEYS),
  ...Array.from('abcdefghijklmnopqrstuvwxyz', (letter) => [
    `Key${letter.toUpperCase()}`,
    `${letter}${letter.toUpperCase()}`,
  ]),
  ...Array.from('0123456789', (digit) => [`Numpad${digit}`, `${digit}${digit}`]),
] as [string, string][]);

/**
 * The character a scanner meant by a key press, or nothing for a key that types none. It goes by
 * the key's place on a US keyboard and by Shift, never by Caps Lock: a scanner in its default
 * mode presses Shift for every capital, whatever the Caps Lock light says. One set to make up for
 * Caps Lock turns the letters' case around while the light is on, so the server matches codes
 * regardless of case (architecture §14).
 */
export function scannedCharacter(press: KeyPress): string | undefined {
  if (press.ctrlKey || press.altKey || press.metaKey) return undefined;
  const characters = US_KEYS.get(press.code);
  if (characters !== undefined) return characters[press.shiftKey ? 1 : 0];
  // A key without a code, as from some virtual keyboards: what it typed, if anything.
  return press.code === '' && press.key.length === 1 ? press.key : undefined;
}
