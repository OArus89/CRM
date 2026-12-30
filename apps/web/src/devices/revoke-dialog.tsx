import type { Device } from '@motoservice/contracts';
import { fill, ru } from '@motoservice/i18n';
import { Alert, Button, Dialog } from '@motoservice/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { isRefusal, ServerUnreachableError } from '../api/client.ts';
import { devicesQuery, revokeDevice } from '../api/devices.ts';

/**
 * How the dialog ended: the device revoked, the user changed their mind, or the device changed
 * since the list showed it, so that the list must be read again first.
 */
export type RevokeOutcome = 'revoked' | 'cancelled' | 'conflict';

/** Asks before revoking DEVICE, which ends its sessions at once (architecture §7.5). */
export function RevokeDialog({
  device,
  onClose,
}: {
  readonly device: Device | null;
  readonly onClose: (outcome: RevokeOutcome) => void;
}) {
  return (
    <Dialog open={device !== null} label={ru.app.devices.revokeDialog.heading}>
      {device !== null && <Confirmation key={device.id} device={device} onClose={onClose} />}
    </Dialog>
  );
}

function Confirmation({
  device,
  onClose,
}: {
  readonly device: Device;
  readonly onClose: (outcome: RevokeOutcome) => void;
}) {
  const queryClient = useQueryClient();
  const revoking = useMutation({
    mutationFn: () => revokeDevice(device),
    onSuccess: (revoked) => {
      // As the server answered, until the list is read again: no revoke button meanwhile.
      queryClient.setQueryData(devicesQuery.queryKey, (list) =>
        list?.map((listed) => (listed.id === revoked.id ? revoked : listed)),
      );
      onClose('revoked');
    },
    onError: (error) => {
      // Changed or gone since the list showed it: the list says what it is now.
      if (isRefusal(error, 'CONFLICT') || isRefusal(error, 'NOT_FOUND')) onClose('conflict');
    },
  });
  const text = ru.app.devices.revokeDialog;
  return (
    <div className="space-y-4 p-6">
      <h2 className="text-lg font-semibold">{text.heading}</h2>
      <p className="text-sm text-muted-foreground">{fill(text.body, { name: device.name })}</p>
      {revoking.error !== null && (
        <Alert variant="destructive">
          {revoking.error instanceof ServerUnreachableError ? text.unreachable : text.failed}
        </Alert>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="outline"
          disabled={revoking.isPending}
          onClick={() => onClose('cancelled')}
        >
          {text.cancel}
        </Button>
        <Button disabled={revoking.isPending} onClick={() => revoking.mutate()}>
          {revoking.isPending ? text.confirming : text.confirm}
        </Button>
      </div>
    </div>
  );
}
