import type { Device } from '@motoservice/contracts';
import { fill, formatDate, formatDateTime, ru } from '@motoservice/i18n';
import { Alert, Button, cn } from '@motoservice/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Monitor, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { createPairingCode, DEVICES_KEY, devicesQuery } from '../api/devices.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { workshopTimeZone } from '../setup/time-zones.ts';
import { PairingCodeDialog, type DeviceKind } from './pairing-code-dialog.tsx';
import { RevokeDialog, type RevokeOutcome } from './revoke-dialog.tsx';

/**
 * Settings → Devices (architecture §7.3–7.5): the PCs and phones the workshop works from, a code
 * that pairs a new one, and revoking one. The server allows it only with devices.manage.
 */
export function DevicesPage() {
  const { session } = useSignedIn();
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{ru.app.devices.heading}</h1>
        <p className="text-sm text-muted-foreground">{ru.app.devices.intro}</p>
      </div>
      {session.permissions.includes('devices.manage') ? (
        <Devices timeZone={workshopTimeZone(session)} />
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.devices.noPermission}</p>
      )}
    </div>
  );
}

function Devices({ timeZone }: { readonly timeZone: string }) {
  const queryClient = useQueryClient();
  const [pairing, setPairing] = useState<DeviceKind | null>(null);
  const [revoking, setRevoking] = useState<Device | null>(null);
  const [conflict, setConflict] = useState(false);
  const code = useMutation({ mutationFn: createPairingCode });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: DEVICES_KEY });

  const startPairing = (kind: DeviceKind) => {
    setPairing(kind);
    code.mutate(kind);
  };

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => startPairing('pc')}>
          <Monitor aria-hidden="true" />
          {ru.app.devices.pairPc}
        </Button>
        <Button variant="outline" onClick={() => startPairing('phone')}>
          <Smartphone aria-hidden="true" />
          {ru.app.devices.pairPhone}
        </Button>
      </div>
      {conflict && (
        <Alert variant="destructive" className="max-w-2xl">
          {ru.app.devices.conflict}
        </Alert>
      )}
      <DeviceList
        timeZone={timeZone}
        onRevoke={(device) => {
          setConflict(false);
          setRevoking(device);
        }}
      />
      <PairingCodeDialog
        kind={pairing}
        code={code.data}
        error={code.error}
        pending={code.isPending}
        timeZone={timeZone}
        onNewCode={() => {
          if (pairing !== null) code.mutate(pairing);
        }}
        onClose={() => {
          setPairing(null);
          code.reset();
          // A device may have paired with the code meanwhile.
          refresh();
        }}
      />
      <RevokeDialog
        device={revoking}
        onClose={(outcome: RevokeOutcome) => {
          setRevoking(null);
          if (outcome === 'conflict') setConflict(true);
          if (outcome !== 'cancelled') refresh();
        }}
      />
    </>
  );
}

function DeviceList({
  timeZone,
  onRevoke,
}: {
  readonly timeZone: string;
  readonly onRevoke: (device: Device) => void;
}) {
  const devices = useQuery(devicesQuery);
  if (devices.data !== undefined) {
    return (
      <ul
        aria-label={ru.app.devices.listLabel}
        className="max-w-2xl divide-y rounded-lg border bg-card"
      >
        {devices.data.map((device) => (
          <DeviceRow
            key={device.id}
            device={device}
            timeZone={timeZone}
            onRevoke={() => onRevoke(device)}
          />
        ))}
      </ul>
    );
  }
  if (devices.isError) {
    return (
      <Alert variant="destructive" className="max-w-2xl space-y-3">
        <p>{ru.app.devices.loadFailed}</p>
        <Button variant="outline" onClick={() => void devices.refetch()}>
          {ru.app.devices.retry}
        </Button>
      </Alert>
    );
  }
  return <p className="text-sm text-muted-foreground">{ru.app.loading}</p>;
}

function DeviceRow({
  device,
  timeZone,
  onRevoke,
}: {
  readonly device: Device;
  readonly timeZone: string;
  readonly onRevoke: () => void;
}) {
  const phone = device.kind === 'phone';
  const Icon = phone ? Smartphone : Monitor;
  return (
    <li
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3',
        device.revokedAt !== null && 'text-muted-foreground',
      )}
    >
      <Icon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 basis-48">
        <p className="flex flex-wrap items-center gap-x-2 font-medium break-words">
          <span className="min-w-0 break-words">{device.name}</span>
          {device.current && (
            <span className="rounded bg-accent px-1.5 py-0.5 text-xs font-normal text-accent-foreground">
              {ru.app.devices.current}
            </span>
          )}
        </p>
        <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
          <span>{phone ? ru.app.devices.kinds.phone : ru.app.devices.kinds.pc}</span>
          <span>
            {fill(ru.app.devices.pairedAt, { date: formatDate(device.pairedAt, timeZone) })}
          </span>
        </p>
        <p className="text-sm text-muted-foreground">{lastUse(device, timeZone)}</p>
      </div>
      {device.revokedAt === null && !device.current && (
        <Button
          variant="outline"
          aria-label={fill(ru.app.devices.revokeNamed, { name: device.name })}
          onClick={onRevoke}
        >
          {ru.app.devices.revoke}
        </Button>
      )}
    </li>
  );
}

/** When the device was revoked, or else when someone last worked from it. */
function lastUse(device: Device, timeZone: string): string {
  if (device.revokedAt !== null) {
    return fill(ru.app.devices.revokedAt, { date: formatDate(device.revokedAt, timeZone) });
  }
  if (device.lastSeenAt === null) return ru.app.devices.neverSeen;
  return fill(ru.app.devices.lastSeenAt, {
    dateTime: formatDateTime(device.lastSeenAt, timeZone),
  });
}
