import type { Client } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { Alert, Button, Dialog } from '@motoservice/ui';
import { useMutation } from '@tanstack/react-query';
import { archiveClient } from '../api/clients.ts';
import { isRefusal, ServerUnreachableError } from '../api/client.ts';

/**
 * How the dialog ended: the client archived, as the server answered; the user changed their mind;
 * or the client changed since the card showed it, so that the card must be read again.
 */
export type ArchiveOutcome =
  | { readonly kind: 'archived'; readonly client: Client }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'changed' };

/** Asks before archiving CLIENT, which drops it out of search but keeps its history (CLI-001). */
export function ArchiveDialog({
  client,
  onClose,
}: {
  readonly client: Client | null;
  readonly onClose: (outcome: ArchiveOutcome) => void;
}) {
  return (
    <Dialog open={client !== null} label={ru.app.clients.archiveDialog.heading}>
      {client !== null && <Confirmation key={client.id} client={client} onClose={onClose} />}
    </Dialog>
  );
}

function Confirmation({
  client,
  onClose,
}: {
  readonly client: Client;
  readonly onClose: (outcome: ArchiveOutcome) => void;
}) {
  const archiving = useMutation({
    mutationFn: () => archiveClient(client),
    onSuccess: (archived) => onClose({ kind: 'archived', client: archived }),
    onError: (error) => {
      // Changed or gone since the card showed it: the card says what it is now.
      if (isRefusal(error, 'CONFLICT') || isRefusal(error, 'NOT_FOUND')) {
        onClose({ kind: 'changed' });
      }
    },
  });
  const text = ru.app.clients.archiveDialog;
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
