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
      if (code === undefined || typingInto(event.target)) return;
      // The scan's Enter must not also press a focused button or submit a form.
      event.preventDefault();
      scanned(code);
    };
    window.addEventListener('keydown', listener, { capture: true });
    return () => window.removeEventListener('keydown', listener, { capture: true });
  }, [settings]);
}

/** Whether keys go to a field that takes them as typing. */
function typingInto(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest(`[${SCAN_INPUT_ATTRIBUTE}]`) !== null) return false;
  if (target instanceof HTMLInputElement) return !NOT_TEXT_INPUTS.has(target.type);
  return (
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  );
}
