import type { ComponentProps } from 'react';
import { cn } from '../cn.ts';

const VARIANTS = {
  default: 'bg-primary text-primary-foreground hover:bg-primary/90',
  outline: 'border bg-transparent hover:bg-accent hover:text-accent-foreground',
  ghost: 'hover:bg-accent hover:text-accent-foreground',
} as const;

export type ButtonVariant = keyof typeof VARIANTS;

export type ButtonProps = ComponentProps<'button'> & { variant?: ButtonVariant };

/**
 * The look of a Button, for a link that acts as one, such as a download. A button marked
 * aria-disabled looks disabled too: it keeps a focus on it, which a disabled one loses.
 */
export function buttonClasses(variant: ButtonVariant = 'default', className?: string): string {
  return cn(
    'inline-flex h-11 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0',
    VARIANTS[variant],
    className,
  );
}

/** A button, 44 px high so that it is easy to hit on a touch screen. A plain button by default. */
export function Button({ className, variant = 'default', type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={buttonClasses(variant, className)} {...props} />;
}
