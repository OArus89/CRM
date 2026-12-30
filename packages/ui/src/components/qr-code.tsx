import { useMemo } from 'react';
import { cn } from '../cn.ts';
import { qrPath } from '../qr.ts';

export interface QrCodeProps {
  readonly text: string;
  /** Its name for screen readers. */
  readonly label: string;
  readonly className?: string;
}

/** TEXT as a QR code: black on white, with its quiet zone, at the width CLASS_NAME gives it. */
export function QrCode({ text, label, className }: QrCodeProps) {
  const { size, path } = useMemo(() => qrPath(text), [text]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className={cn('block', className)}
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
