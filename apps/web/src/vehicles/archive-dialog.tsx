import type { Vehicle } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { Alert, Button, Dialog } from '@motoservice/ui';
import { useMutation } from '@tanstack/react-query';
import { isRefusal, ServerUnreachableError } from '../api/client.ts';
import { archiveVehicle } from '../api/vehicles.ts';

/**
 * How the dialog ended: the vehicle archived, as the server answered; the user changed their
 * mind; or the vehicle changed since the card showed it, so that the card must be read again.
 */
export type ArchiveOutcome =
  | { readonly kind: 'archived'; readonly vehicle: Vehicle }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'changed' };

/**
 * Asks before archiving VEHICLE, which drops it out of the list, search, scanning and pickers, but
 * keeps its card and history (docs/modules/vehicles.md, Archiving).
 */
export function ArchiveDialog({
  vehicle,
  onClose,
}: {
  readonly vehicle: Vehicle | null;
  readonly onClose: (outcome: ArchiveOutcome) => void;
}) {
  return (
    <Dialog open={vehicle !== null} label={ru.app.vehicles.archiveDialog.heading}>
      {vehicle !== null && <Confirmation key={vehicle.id} vehicle={vehicle} onClose={onClose} />}
    </Dialog>
  );
}

function Confirmation({
  vehicle,
  onClose,
}: {
  readonly vehicle: Vehicle;
  readonly onClose: (outcome: ArchiveOutcome) => void;
}) {
  const archiving = useMutation({
    mutationFn: () => archiveVehicle(vehicle),
    onSuccess: (archived) => onClose({ kind: 'archived', vehicle: archived }),
    onError: (error) => {
      // Changed or gone since the card showed it: the card says what it is now.
      if (isRefusal(error, 'CONFLICT') || isRefusal(error, 'NOT_FOUND')) {
        onClose({ kind: 'changed' });
      }
    },
  });
  const text = ru.app.vehicles.archiveDialog;
  return (
    <div className="space-y-4 p-6">
      <h2 className="text-lg font-semibold">{text.heading}</h2>
      <p className="text-sm text-muted-foreground">{text.body}</p>
      {archiving.error !== null && (
        <Alert variant="destructive">
          {archiving.error instanceof ServerUnreachableError ? text.unreachable : text.failed}
        </Alert>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="outline"
          disabled={archiving.isPending}
          onClick={() => onClose({ kind: 'cancelled' })}
        >
          {text.cancel}
        </Button>
        <Button disabled={archiving.isPending} onClick={() => archiving.mutate()}>
          {archiving.isPending ? text.confirming : text.confirm}
        </Button>
      </div>
    </div>
  );
}
