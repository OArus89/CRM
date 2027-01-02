import type { Vehicle } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { Alert, Button } from '@motoservice/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { isRefusal, isTransient } from '../api/client.ts';
import { clientQuery } from '../api/clients.ts';
import { vehicleQuery } from '../api/vehicles.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { usePathParam, useSearchParams } from '../routes/route-params.ts';
import type { PickedClient } from './client-picker.tsx';
import { VehicleForm } from './vehicle-form.tsx';
import { vehicleChanged } from './vehicle-page.tsx';

/**
 * What the new vehicle's address may hold: its client, when the form opens from the client's
 * card, and its VIN, when it opens from a scan that matched no vehicle.
 */
export interface NewVehicleSearch {
  readonly clientId?: string;
  readonly vin?: string;
}

/** Reads the new vehicle's address, whatever a user typed into it. */
export function newVehicleSearch(search: Record<string, unknown>): NewVehicleSearch {
  const text = (value: unknown): string =>
    typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  const clientId = text(search.clientId);
  const vin = text(search.vin);
  return { ...(clientId !== '' && { clientId }), ...(vin !== '' && { vin }) };
}

function FormPage({
  heading,
  children,
}: {
  readonly heading: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{heading}</h1>
      {children}
    </div>
  );
}

/** A new vehicle: the form, then the new vehicle's card once the server has saved it. */
export function NewVehiclePage() {
  const { session } = useSignedIn();
  const search = useSearchParams(newVehicleSearch);
  return (
    <FormPage heading={ru.app.vehicles.form.createHeading}>
      {session.permissions.includes('vehicles.create') ? (
        <NewForm
          key={`${search.clientId ?? ''} ${search.vin ?? ''}`}
          clientId={search.clientId}
          vin={search.vin ?? ''}
          canReadClients={session.permissions.includes('clients.read')}
        />
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.vehicles.form.noCreatePermission}</p>
      )}
    </FormPage>
  );
}

function NewForm({
  clientId,
  vin,
  canReadClients,
}: {
  readonly clientId: string | undefined;
  readonly vin: string;
  readonly canReadClients: boolean;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const reading = clientId !== undefined && canReadClients;
  // Read as the form opens, and not again by itself: the form takes the client only then.
  const client = useQuery({
    ...clientQuery(clientId ?? ''),
    enabled: reading,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (reading && client.isPending) {
    return <p className="text-sm text-muted-foreground">{ru.app.loading}</p>;
  }
  // The client the form was opened for, unread for now: never a form that quietly has none. One
  // the server refuses, such as one it doesn't have, leaves the choice to the user. Once the form
  // is open, a read that fails later keeps it, and what the user typed in it.
  if (reading && client.data === undefined && client.isError && isTransient(client.error)) {
    return (
      <Alert variant="destructive" className="max-w-xl space-y-3">
        <p>{ru.app.vehicles.form.clientLoadFailed}</p>
        <Button variant="outline" onClick={() => void client.refetch()}>
          {ru.app.vehicles.retry}
        </Button>
      </Alert>
    );
  }
  // Only an active client takes a new vehicle: one archived or gone leaves the choice to the user.
  const picked: PickedClient | null =
    client.data !== undefined && client.data.archivedAt === null
      ? { id: client.data.id, name: client.data.name, phone: client.data.phone }
      : null;
  const saved = (vehicle: Vehicle) => {
    vehicleChanged(queryClient, vehicle);
    void navigate({ to: '/vehicles/$vehicleId', params: { vehicleId: vehicle.id } });
  };
  // Back to where the form was opened from: the client's card, or the list.
  const cancel = () =>
    void (clientId === undefined
      ? navigate({ to: '/vehicles' })
      : navigate({ to: '/clients/$clientId', params: { clientId } }));
  return <VehicleForm initialClient={picked} initialVin={vin} onSaved={saved} onCancel={cancel} />;
}

/** Editing a vehicle: the form, from the vehicle as it was read, then its card once saved. */
export function EditVehiclePage() {
  const vehicleId = usePathParam('vehicleId');
  const { session } = useSignedIn();
  const allowed =
    session.permissions.includes('vehicles.read') && session.permissions.includes('vehicles.edit');
  return (
    <FormPage heading={ru.app.vehicles.form.editHeading}>
      {allowed ? (
        // A form of its own for each vehicle, should only the vehicle in the address change.
        <EditForm key={vehicleId} vehicleId={vehicleId} />
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.vehicles.form.noEditPermission}</p>
      )}
    </FormPage>
  );
}

function EditForm({ vehicleId }: { readonly vehicleId: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Read again only when the user asks: a refresh meanwhile would move the ground under the form.
  const vehicle = useQuery({
    ...vehicleQuery(vehicleId),
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  // Each reload starts the form over, from the vehicle as it is now.
  const [generation, setGeneration] = useState(0);
  const toCard = () => void navigate({ to: '/vehicles/$vehicleId', params: { vehicleId } });
  const text = ru.app.vehicles;

  if (vehicle.data === undefined) {
    if (vehicle.isError) {
      if (isRefusal(vehicle.error, 'NOT_FOUND')) {
        return <p className="text-sm text-muted-foreground">{text.card.notFound}</p>;
      }
      return (
        <Alert variant="destructive" className="max-w-xl space-y-3">
          <p>{text.card.loadFailed}</p>
          <Button variant="outline" onClick={() => void vehicle.refetch()}>
            {text.retry}
          </Button>
        </Alert>
      );
    }
    return <p className="text-sm text-muted-foreground">{ru.app.loading}</p>;
  }
  if (vehicle.data.archivedAt !== null) {
    return (
      <div className="max-w-xl space-y-3">
        <Alert variant="destructive">{text.form.archived}</Alert>
        <Link
          to="/vehicles/$vehicleId"
          params={{ vehicleId }}
          className="text-link underline-offset-4 hover:underline"
        >
          {text.form.toCard}
        </Link>
      </div>
    );
  }
  return (
    <VehicleForm
      key={generation}
      vehicle={vehicle.data}
      onSaved={(saved) => {
        vehicleChanged(queryClient, saved);
        toCard();
      }}
      onCancel={toCard}
      onReload={async () => {
        const reloaded = await vehicle.refetch();
        if (!reloaded.isSuccess) return false;
        setGeneration((previous) => previous + 1);
        return true;
      }}
    />
  );
}
