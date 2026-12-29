import type { ComponentProps } from 'react';
import { cn } from '../cn.ts';

const VARIANTS = {
  default: 'bg-card text-card-foreground',
  destructive: 'border-destructive/50 bg-card text-destructive',
} as const;

export type AlertProps = ComponentProps<'div'> & { variant?: keyof typeof VARIANTS };

/** A message that needs attention now; screen readers announce it as it appears. */
export function Alert({ className, variant = 'default', ...props }: AlertProps) {
  return (
    <div
      role="alert"
      className={cn('w-full rounded-lg border px-4 py-3 text-sm', VARIANTS[variant], className)}
      {...props}
    />
  );
}

export function AlertTitle({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('font-medium', className)} {...props} />;
}

export function AlertDescription({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('mt-1 text-card-foreground/80', className)} {...props} />;
}
