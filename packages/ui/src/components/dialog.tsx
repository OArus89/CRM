import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { cn } from '../cn.ts';

export interface DialogProps {
  readonly open: boolean;
  /** Its name for screen readers. */
  readonly label: string;
  /**
   * What takes focus when it opens, in place of the first thing that can: such as the button that
   * leaves things as they are, so that a second Enter does nothing it shouldn't.
   */
  readonly initialFocus?: RefObject<HTMLElement | null>;
  readonly className?: string;
  readonly children: ReactNode;
}

/**
 * A modal dialog over the page, which stays until the page closes it: Escape and a click beside
 * it do nothing, so a task such as signing in again can't be skipped. The page behind keeps its
 * state, such as what was typed. Like Drawer, it is a `<dialog>`, which keeps focus inside.
 */
export function Dialog({ open, label, initialFocus, className, children }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);

  const show = (element: HTMLDialogElement) => {
    element.showModal();
    initialFocus?.current?.focus();
  };

  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (open && !element.open) show(element);
    if (!open && element.open) element.close();
  });

  return (
    <dialog
      ref={dialog}
      aria-label={label}
      onCancel={(event) => event.preventDefault()}
      // A browser may close it anyway, after a second Escape: it opens again while still needed.
      onClose={() => {
        if (open && dialog.current !== null) show(dialog.current);
      }}
      className={cn(
        'm-auto w-[calc(100%-2rem)] max-w-md rounded-xl border bg-card p-0 text-card-foreground shadow-lg backdrop:bg-black/70',
        className,
      )}
    >
      {children}
    </dialog>
  );
}
