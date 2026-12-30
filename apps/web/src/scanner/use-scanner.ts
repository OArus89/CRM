import { useEffect, useEffectEvent } from 'react';
import { DEFAULT_SCANNER_SETTINGS, ScanDetector, type ScannerSettings } from './detector.ts';

/**
 * Marks a text field as scan-aware, such as a search box: a scan typed into it is resolved like
 * one typed anywhere else. The field clears what the scanner typed into it itself.
 */
export const SCAN_INPUT_ATTRIBUTE = 'data-scan-input';

const NOT_TEXT_INPUTS = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

/**
 * Hands every scan on the page to ON_SCAN (architecture §12): one typed while no text field has
 * focus, or into a scan-aware one. A scan into any other field stays there, as typing.
 *
 * Outside text fields, the keys of a scan never act on the focused control, except the first,
 * which comes before anything can tell it from a key pressed by hand.
 */
export function useScanner(
  onScan: (code: string) => void,
  settings: ScannerSettings = DEFAULT_SCANNER_SETTINGS,
): void {
  const scanned = useEffectEvent(onScan);

  useEffect(() => {
    const detector = new ScanDetector(settings);
    const listener = (event: KeyboardEvent) => {
      const code = detector.press(event);
      const field = fieldOf(event.target);
      if (field === 'text') return;
      if (code !== undefined) {
        // The scan's Enter must not also press a focused button or submit a form.
        event.preventDefault();
        scanned(code);
      } else if (field === 'none' && detector.continuesScan) {
        // Nor may its other keys: a space in the code would press a focused button.
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', listener, { capture: true });
    return () => window.removeEventListener('keydown', listener, { capture: true });
  }, [settings]);
}

/** Where keys go: a field that takes them as typing, a scan-aware one, or neither. */
function fieldOf(target: EventTarget | null): 'text' | 'scan-aware' | 'none' {
  if (!(target instanceof HTMLElement)) return 'none';
  if (target.closest(`[${SCAN_INPUT_ATTRIBUTE}]`) !== null) return 'scan-aware';
  const typing =
    target instanceof HTMLInputElement
      ? !NOT_TEXT_INPUTS.has(target.type)
      : target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target.isContentEditable;
  return typing ? 'text' : 'none';
}
