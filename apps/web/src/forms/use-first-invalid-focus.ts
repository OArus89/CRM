import { useLayoutEffect, useRef, useState } from 'react';

/**
 * Moves the focus to a form's first invalid field, the first that says so with aria-invalid, once
 * the errors of a submit show, so that the keyboard goes where it is needed. Give the returned ref
 * to the form, and call the returned function where the errors are found: on submit, or in the
 * server's answer. A focus the user has taken out of the form meanwhile stays where it is.
 */
export function useFirstInvalidFocus() {
  const form = useRef<HTMLFormElement>(null);
  // Counts the requests, each of which moves the focus once, after the render that shows its errors.
  const [requests, setRequests] = useState(0);
  // A layout effect runs before the effects that give the focus back to a button that a save
  // disabled, once the save ends (use-focus-kept.ts): those find it taken, and leave it.
  useLayoutEffect(() => {
    const shown = form.current;
    if (requests === 0 || shown === null) return;
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body && !shown.contains(focused)) return;
    shown.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [requests]);
  return [form, () => setRequests((count) => count + 1)] as const;
}
