import type { Service } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { Alert, Button, Dialog } from '@motoservice/ui';
import { useMutation } from '@tanstack/react-query';
import { isRefusal, ServerUnreachableError } from '../api/client.ts';
import { archiveService } from '../api/services.ts';

/**
 * How the dialog ended: the service archived, as the server answered; the user changed their
 * mind; or the service changed since the page showed it, so that the page must read it again.
 */
export type ArchiveOutcome =
  | { readonly kind: 'archived'; readonly service: Service }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'changed' };

/**
 * Asks before archiving SERVICE, which takes it out of the list, search, the categories and the
 * work order's picker, while work orders keep what they copied (docs/modules/services.md,
 * Archiving).
 */
export function ArchiveDialog({
  service,
  onClose,
}: {
  readonly service: Service | null;
  readonly onClose: (outcome: ArchiveOutcome) => void;
}) {
  return (
    <Dialog open={service !== null} label={ru.app.services.archiveDialog.heading}>
      {service !== null && <Confirmation key={service.id} service={service} onClose={onClose} />}
    </Dialog>
  );
}

function Confirmation({
  service,
  onClose,
}: {
  readonly service: Service;
  readonly onClose: (outcome: ArchiveOutcome) => void;
}) {
  const archiving = useMutation({
    mutationFn: () => archiveService(service),
    onSuccess: (archived) => onClose({ kind: 'archived', service: archived }),
    onError: (error) => {
      // Changed or gone since the page showed it: the page says what it is now.
      if (isRefusal(error, 'CONFLICT') || isRefusal(error, 'NOT_FOUND')) {
        onClose({ kind: 'changed' });
      }
    },
  });
  const text = ru.app.services.archiveDialog;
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
