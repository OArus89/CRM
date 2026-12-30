import type { PairingCode } from '@motoservice/contracts';
import { fill, formatTime, ru } from '@motoservice/i18n';
import { Alert, Button, Dialog, QrCode } from '@motoservice/ui';
import { ServerUnreachableError } from '../api/client.ts';

export type DeviceKind = 'pc' | 'phone';

/**
 * The code that pairs a new PC (architecture §7.3) or phone (§7.4), with what to do on it. The
 * page asks for the code; a new one ends the one shown before.
 */
export function PairingCodeDialog({
  kind,
  code,
  error,
  pending,
  timeZone,
  onNewCode,
  onClose,
}: {
  readonly kind: DeviceKind | null;
  readonly code: PairingCode | undefined;
  readonly error: Error | null;
  readonly pending: boolean;
  readonly timeZone: string;
  readonly onNewCode: () => void;
  readonly onClose: () => void;
}) {
  const text = ru.app.devices.code;
  const heading = kind === 'phone' ? text.phoneHeading : text.pcHeading;
  return (
    <Dialog open={kind !== null} label={heading} className="max-w-lg">
      {kind !== null && (
        <div className="space-y-4 p-6">
          <h2 className="text-lg font-semibold">{heading}</h2>
          {code !== undefined && code.kind === kind ? (
            kind === 'pc' ? (
              <PcSteps code={code} timeZone={timeZone} />
            ) : (
              <PhoneSteps code={code} timeZone={timeZone} />
            )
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

function PcSteps({ code, timeZone }: { readonly code: PairingCode; readonly timeZone: string }) {
  const text = ru.app.devices.code;
  return (
    <>
      <ol className="list-decimal space-y-3 pl-5 text-sm">
        <li className="space-y-1">
          <p>{code.bootstrapUrl === null ? text.pcCertificateNoUrl : text.pcCertificate}</p>
          {code.bootstrapUrl !== null && <p className="font-mono break-all">{code.bootstrapUrl}</p>}
          <p className="text-muted-foreground">{text.fingerprint}</p>
          <p className="font-mono text-xs break-all">{code.caFingerprint}</p>
        </li>
        <li>{text.pcCode}</li>
      </ol>
      <Code code={code} timeZone={timeZone} />
    </>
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
      <Code code={code} timeZone={timeZone} />
    </>
  );
}

function Code({ code, timeZone }: { readonly code: PairingCode; readonly timeZone: string }) {
  const text = ru.app.devices.code;
  return (
    <div className="space-y-1 text-center">
      <p className="text-sm text-muted-foreground">{text.codeLabel}</p>
      <p className="font-mono text-3xl font-semibold tracking-widest">{code.code}</p>
      <p className="text-sm text-muted-foreground">
        {fill(text.expires, { time: formatTime(code.expiresAt, timeZone) })}
      </p>
    </div>
  );
}
