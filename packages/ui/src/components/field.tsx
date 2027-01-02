import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '../cn.ts';

const CONTROL =
  'w-full min-w-0 rounded-md border border-input bg-background px-3 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50 md:text-sm';

export function Input({ className, type = 'text', ...props }: ComponentProps<'input'>) {
  return <input type={type} className={cn('h-11', CONTROL, className)} {...props} />;
}

/** Text of several lines, such as an address or notes. */
export function Textarea({ className, rows = 3, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea rows={rows} className={cn('min-h-20 resize-y py-2', CONTROL, className)} {...props} />
  );
}

/** A choice from a list: the browser's own, which works with any keyboard and screen reader. */
export function Select({ className, ...props }: ComponentProps<'select'>) {
  return <select className={cn('h-11', CONTROL, className)} {...props} />;
}

/** One choice of several: give each of a group the same name, and a label around it. */
export function Radio({ className, ...props }: Omit<ComponentProps<'input'>, 'type'>) {
  return (
    <input type="radio" className={cn('size-5 shrink-0 accent-primary', className)} {...props} />
  );
}

export function Checkbox({ className, ...props }: Omit<ComponentProps<'input'>, 'type'>) {
  return (
    <input type="checkbox" className={cn('size-5 shrink-0 accent-primary', className)} {...props} />
  );
}

/** What a field gives its control, so that the label, the hint and the error belong to it. */
export interface FieldControl {
  readonly id: string;
  readonly 'aria-describedby'?: string;
  readonly 'aria-invalid'?: true;
}

export interface FieldProps {
  readonly label: string;
  readonly hint?: string;
  /** What is wrong with the value, if anything; screen readers announce it as it appears. */
  readonly error?: string;
  readonly className?: string;
  readonly children: (control: FieldControl) => ReactNode;
}

/** A labelled form control, with an optional hint and error below it. */
export function Field({ label, hint, error, className, children }: FieldProps) {
  const id = useId();
  const hintId = hint === undefined ? undefined : `${id}-hint`;
  const errorId = error === undefined ? undefined : `${id}-error`;
  const describedBy = [hintId, errorId].filter((part) => part !== undefined).join(' ');
  return (
    <div className={cn('grid gap-2', className)}>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children({
        id,
        ...(describedBy !== '' && { 'aria-describedby': describedBy }),
        ...(error !== undefined && { 'aria-invalid': true }),
      })}
      {hint !== undefined && (
        <p id={hintId} className="text-sm text-muted-foreground">
          {hint}
        </p>
      )}
      {error !== undefined && (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
