import { useEffect, useRef, type ReactNode } from 'react';
import { cn } from '../cn.ts';

export interface DrawerProps {
  readonly open: boolean;
  /** Called when the drawer closes itself: on Escape, or a click beside it. */
  readonly onClose: () => void;
  /** Its name for screen readers. */
  readonly label: string;
  readonly className?: string;
  readonly children: ReactNode;
}

/**
 * A panel over the left of the page, such as the menu on a narrow screen. It is a modal
 * `<dialog>`: the browser keeps focus inside it, closes it on Escape, and gives focus back when it
 * closes, with no injected styles for the server's CSP to refuse.
 */
export function Drawer({ open, onClose, label, className, children }: DrawerProps) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      aria-label={label}
      onClose={onClose}
      // A click on the backdrop lands on the dialog itself: the content covers all of the rest.
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className={cn(
        'fixed inset-y-0 left-0 m-0 h-dvh max-h-none w-72 max-w-[85vw] border-r bg-card p-0 text-card-foreground backdrop:bg-black/60',
        className,
      )}
    >
      {children}
    </dialog>
  );
}
