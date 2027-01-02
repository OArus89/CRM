import { useEffect, useRef } from 'react';

/**
 * A button that is disabled while BUSY, such as Save while the form saves. The browser moves
 * the focus off a button as it is disabled, to the page; so once BUSY ends, a focus still on the
 * page goes back to the button, and the keyboard carries on from where it was. Give the returned
 * ref to the button.
 */
export function useFocusKept(busy: boolean) {
  const button = useRef<HTMLButtonElement>(null);
  const wasBusy = useRef(busy);
  useEffect(() => {
    const ended = wasBusy.current && !busy;
    wasBusy.current = busy;
    const onPage = document.activeElement === null || document.activeElement === document.body;
    if (ended && onPage) button.current?.focus();
  }, [busy]);
  return button;
}
