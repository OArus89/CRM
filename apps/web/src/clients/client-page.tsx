import type { Client, Vehicle } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { Alert, Button, buttonClasses } from '@motoservice/ui';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, Archive, ArchiveRestore, Pencil, Phone, Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { isRefusal } from '../api/client.ts';
import { CLIENTS_KEY, clientQuery, restoreClient } from '../api/clients.ts';
import { clientVehiclesQuery } from '../api/vehicles.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { usePathParam } from '../routes/route-params.ts';
import { vehicleTitle } from '../vehicles/vehicle-text.ts';
import { ArchiveDialog, type ArchiveOutcome } from './archive-dialog.tsx';

/**
 * A client's card (docs/modules/clients.md, Web): contacts, vehicles, and editing, archiving and
 * restoring it. An archived client's card offers only restoring it.
 */
export function ClientPage() {
  const clientId = usePathParam('clientId');
  const { session } = useSignedIn();
  return (
    <div className="max-w-3xl space-y-4">
      <Link
        to="/clients"
        className="inline-flex h-11 items-center gap-2 text-sm text-link underline-offset-4 hover:underline"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        {ru.app.clients.card.back}
      </Link>
      {session.permissions.includes('clients.read') ? (
        // The router keeps this page when only the client changes, as on Back: a card of its own
        // for each, so that nothing open on one, such as a dialog, goes on over another.
        <Card key={clientId} clientId={clientId} permissions={session.permissions} />
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.clients.noPermission}</p>
      )}
    </div>
  );
}

/** What changing a client leaves: its card as the server answered, and every list refreshed. */
export function clientChanged(queryClient: QueryClient, client: Client): void {
  queryClient.setQueryData(clientQuery(client.id).queryKey, client);
  void queryClient.invalidateQueries({ queryKey: [...CLIENTS_KEY, 'list'] });
}

function Card({
  clientId,
  permissions,
}: {
  readonly clientId: string;
  readonly permissions: readonly string[];
}) {
  const queryClient = useQueryClient();
  const client = useQuery(clientQuery(clientId));
  const [archiving, setArchiving] = useState<Client | null>(null);
  const [changed, setChanged] = useState(false);
  const text = ru.app.clients.card;

  const restoring = useMutation({
    mutationFn: restoreClient,
    onMutate: () => setChanged(false),
    onSuccess: (restored) => clientChanged(queryClient, restored),
    onError: (error) => {
      if (isRefusal(error, 'CONFLICT')) {
        setChanged(true);
        void client.refetch();
      }
    },
  });

  if (client.data === undefined) {
    if (client.isError) {
      if (isRefusal(client.error, 'NOT_FOUND')) {
        return <p className="text-sm text-muted-foreground">{text.notFound}</p>;
      }
      return (
        <Alert variant="destructive" className="space-y-3">
          <p>{text.loadFailed}</p>
          <Button variant="outline" onClick={() => void client.refetch()}>
            {ru.app.clients.retry}
          </Button>
        </Alert>
      );
    }
    return <p className="text-sm text-muted-foreground">{ru.app.loading}</p>;
  }

  const shown = client.data;
  const archived = shown.archivedAt !== null;
  const canEdit = permissions.includes('clients.edit');
  const canArchive = permissions.includes('clients.archive');

  const closeArchive = (outcome: ArchiveOutcome) => {
    setArchiving(null);
    if (outcome.kind === 'archived') clientChanged(queryClient, outcome.client);
    if (outcome.kind === 'changed') {
      setChanged(true);
      void client.refetch();
    }
  };

  return (
    <>
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight break-words">{shown.name}</h1>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <span>
            {shown.type === 'organization'
              ? ru.app.clients.types.organization
              : ru.app.clients.types.individual}
          </span>
          {archived && (
            <span className="rounded bg-accent px-1.5 py-0.5 text-xs text-accent-foreground">
              {text.archived}
            </span>
          )}
        </p>
      </div>
      {changed && <Alert variant="destructive">{text.changed}</Alert>}
      {archived && restoring.isError && !isRefusal(restoring.error, 'CONFLICT') && (
        <Alert variant="destructive">{text.restoreFailed}</Alert>
      )}
      <div className="flex flex-wrap gap-2">
        {archived
          ? canArchive && (
              <Button disabled={restoring.isPending} onClick={() => restoring.mutate(shown)}>
                <ArchiveRestore aria-hidden="true" />
                {restoring.isPending ? text.restoring : text.restore}
              </Button>
            )
          : [
              canEdit && (
                <Link
                  key="edit"
                  to="/clients/$clientId/edit"
                  params={{ clientId: shown.id }}
                  className={buttonClasses()}
                >
                  <Pencil aria-hidden="true" />
                  {text.edit}
                </Link>
              ),
              canArchive && (
                <Button
                  key="archive"
                  variant="outline"
                  onClick={() => {
                    setChanged(false);
                    setArchiving(shown);
                  }}
                >
                  <Archive aria-hidden="true" />
                  {text.archive}
                </Button>
              ),
            ]}
      </div>
      {[shown.phone, shown.email, shown.contacts, shown.address, shown.notes].some(
        (detail) => detail !== null,
      ) && (
        <dl className="grid gap-4 rounded-lg border bg-card p-4">
          {shown.phone !== null && (
            <Detail term={ru.app.clients.form.phone}>
              <a
                href={`tel:${shown.phone.replace(/[^\d+]/g, '')}`}
                className="inline-flex min-h-11 items-center gap-2 text-link underline-offset-4 hover:underline"
              >
                <Phone aria-hidden="true" className="size-4" />
                {shown.phone}
              </a>
            </Detail>
          )}
          {shown.email !== null && <Detail term={text.email}>{shown.email}</Detail>}
          {shown.contacts !== null && <Detail term={text.contacts}>{shown.contacts}</Detail>}
          {shown.address !== null && <Detail term={text.address}>{shown.address}</Detail>}
          {shown.notes !== null && <Detail term={text.notes}>{shown.notes}</Detail>}
        </dl>
      )}
      {permissions.includes('vehicles.read') && (
        <Vehicles
          clientId={shown.id}
          canAdd={!archived && permissions.includes('vehicles.create')}
        />
      )}
      <ArchiveDialog client={archiving} onClose={closeArchive} />
    </>
  );
}

function Detail({ term, children }: { readonly term: string; readonly children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <dt className="text-sm text-muted-foreground">{term}</dt>
      <dd className="break-words whitespace-pre-line">{children}</dd>
    </div>
  );
}

/** The client's active vehicles (CLI-003), each a link to its card, and adding one. */
function Vehicles({ clientId, canAdd }: { readonly clientId: string; readonly canAdd: boolean }) {
  const vehicles = useInfiniteQuery(clientVehiclesQuery(clientId));
  const text = ru.app.clients.card;
  return (
    <section aria-labelledby="client-vehicles" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="client-vehicles" className="text-lg font-semibold">
          {text.vehicles}
        </h2>
        {canAdd && (
          <Link to="/vehicles/new" search={{ clientId }} className={buttonClasses('outline')}>
            <Plus aria-hidden="true" />
            {text.addVehicle}
          </Link>
        )}
      </div>
      {vehicles.data !== undefined ? (
        <VehicleRows vehicles={vehicles.data.pages.flatMap((page) => page.items)} />
      ) : vehicles.isError ? (
        <Alert variant="destructive" className="space-y-3">
          <p>{text.vehiclesFailed}</p>
          <Button variant="outline" onClick={() => void vehicles.refetch()}>
            {ru.app.clients.retry}
          </Button>
        </Alert>
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.loading}</p>
      )}
      {vehicles.hasNextPage && (
        <Button
          variant="outline"
          disabled={vehicles.isFetchingNextPage}
          onClick={() => void vehicles.fetchNextPage()}
        >
          {vehicles.isFetchingNextPage ? ru.app.loading : ru.app.clients.more}
        </Button>
      )}
    </section>
  );
}

function VehicleRows({ vehicles }: { readonly vehicles: readonly Vehicle[] }) {
  if (vehicles.length === 0) {
    return <p className="text-sm text-muted-foreground">{ru.app.clients.card.noVehicles}</p>;
  }
  return (
    <ul className="divide-y rounded-lg border bg-card">
      {vehicles.map((vehicle) => (
        <li key={vehicle.id}>
          <Link
            to="/vehicles/$vehicleId"
            params={{ vehicleId: vehicle.id }}
            className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2"
          >
            <span className="min-w-0 flex-1 basis-48 font-medium break-words">
              {vehicleTitle(vehicle)}
            </span>
            {vehicle.registration !== null && (
              <span className="text-sm text-muted-foreground">{vehicle.registration}</span>
            )}
            {vehicle.vin !== null && (
              <span className="font-mono text-sm break-all text-muted-foreground">
                {vehicle.vin}
              </span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}
