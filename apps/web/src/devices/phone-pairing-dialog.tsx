import type { PairingCode } from '@motoservice/contracts';
import { fill, formatTime, ru } from '@motoservice/i18n';
import { Alert, Button, Dialog, QrCode } from '@motoservice/ui';
import { ServerUnreachableError } from '../api/client.ts';

/**
 * The QR code that pairs a new phone (architecture §7.4), with what to do on it. The page asks for
 * the code inside it; a new one ends the one shown before. A PC needs none: signing in on it pairs
 * it (§7.3).
 */
export function PhonePairingDialog({
  open,
  code,
  error,
  pending,
  timeZone,
  onNewCode,
  onClose,
}: {
  readonly open: boolean;
  readonly code: PairingCode | undefined;
  readonly error: Error | null;
  readonly pending: boolean;
  readonly timeZone: string;
  readonly onNewCode: () => void;
  readonly onClose: () => void;
}) {
  const text = ru.app.devices.code;
  return (
    <Dialog open={open} label={text.phoneHeading} className="max-w-lg">
      {open && (
        <div className="space-y-4 p-6">
          <h2 className="text-lg font-semibold">{text.phoneHeading}</h2>
          {code !== undefined && code.kind === 'phone' ? (
            <PhoneSteps code={code} timeZone={timeZone} />
          ) : error !== null ? (
            <Alert variant="destructive">
              {error instanceof ServerUnreachableError ? text.unreachable : text.failed}
            </Alert>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {text.creating}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" disabled={pending} onClick={onNewCode}>
              {text.newCode}
            </Button>
            <Button onClick={onClose}>{text.close}</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function PhoneSteps({ code, timeZone }: { readonly code: PairingCode; readonly timeZone: string }) {
  const text = ru.app.devices.code;
  if (code.qrText === null) return <Alert variant="destructive">{text.phoneUnavailable}</Alert>;
  return (
    <>
      <ol className="list-decimal space-y-3 pl-5 text-sm">
        <li className="space-y-1">
          <p>{text.phoneApp}</p>
          {code.bootstrapUrl !== null && <p className="font-mono break-all">{code.bootstrapUrl}</p>}
        </li>
        <li>{text.phoneScan}</li>
      </ol>
      <QrCode text={code.qrText} label={text.qrLabel} className="mx-auto w-full max-w-64" />
      <p className="text-center text-sm text-muted-foreground">
        {fill(text.expires, { time: formatTime(code.expiresAt, timeZone) })}
      </p>
    </>
  );
}
