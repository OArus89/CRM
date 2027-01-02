import type { Vehicle, VehicleReading } from '@motoservice/contracts';
import { fill, formatCalendarDate, formatInteger, formatReading, ru } from '@motoservice/i18n';
import { Alert, Button, buttonClasses } from '@motoservice/ui';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Archive, ArchiveRestore, ArrowLeft, Gauge, Pencil } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { isRefusal } from '../api/client.ts';
import { CLIENTS_KEY } from '../api/clients.ts';
import { readingsQuery, restoreVehicle, VEHICLES_KEY, vehicleQuery } from '../api/vehicles.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { usePathParam } from '../routes/route-params.ts';
import { workshopTimeZone } from '../setup/time-zones.ts';
import { ArchiveDialog, type ArchiveOutcome } from './archive-dialog.tsx';
import { ReadingDialog, type ReadingOutcome } from './reading-dialog.tsx';
import { categoryName, latestReadingText, readingTypeName, vehicleTitle } from './vehicle-text.ts';

/**
 * A vehicle's card (docs/modules/vehicles.md, Web): its fields, its client, its readings with
 * their history, and editing, archiving and restoring it. An archived vehicle's card offers only
 * restoring it.
 */
export function VehiclePage() {
  const vehicleId = usePathParam('vehicleId');
  const { session } = useSignedIn();
  return (
    <div className="max-w-3xl space-y-4">
      <Link
        to="/vehicles"
        className="inline-flex h-11 items-center gap-2 text-sm text-link underline-offset-4 hover:underline"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        {ru.app.vehicles.card.back}
      </Link>
      {session.permissions.includes('vehicles.read') ? (
        // The router keeps this page when only the vehicle changes, as on Back: a card of its own
        // for each, so that nothing open on one, such as a dialog, goes on over another.
        <Card
          key={vehicleId}
          vehicleId={vehicleId}
          permissions={session.permissions}
          timeZone={workshopTimeZone(session)}
        />
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.vehicles.noPermission}</p>
      )}
    </div>
  );
}

/**
 * What changing a vehicle leaves: its card as the server answered, and every list refreshed,
 * clients' too, which count and list their vehicles.
 */
export function vehicleChanged(queryClient: QueryClient, vehicle: Vehicle): void {
  queryClient.setQueryData(vehicleQuery(vehicle.id).queryKey, vehicle);
  void queryClient.invalidateQueries({ queryKey: [...VEHICLES_KEY, 'list'] });
  void queryClient.invalidateQueries({ queryKey: CLIENTS_KEY });
}

function Card({
  vehicleId,
  permissions,
  timeZone,
}: {
  readonly vehicleId: string;
  readonly permissions: readonly string[];
  readonly timeZone: string;
}) {
  const queryClient = useQueryClient();
  const vehicle = useQuery(vehicleQuery(vehicleId));
  const [archiving, setArchiving] = useState<Vehicle | null>(null);
  const [changed, setChanged] = useState(false);
  const text = ru.app.vehicles.card;

  const restoring = useMutation({
    mutationFn: restoreVehicle,
    onMutate: () => setChanged(false),
    onSuccess: (restored) => vehicleChanged(queryClient, restored),
    onError: (error) => {
      if (isRefusal(error, 'CONFLICT')) {
        setChanged(true);
        void vehicle.refetch();
      }
    },
  });

  if (vehicle.data === undefined) {
    if (vehicle.isError) {
      if (isRefusal(vehicle.error, 'NOT_FOUND')) {
        return <p className="text-sm text-muted-foreground">{text.notFound}</p>;
      }
      return (
        <Alert variant="destructive" className="space-y-3">
          <p>{text.loadFailed}</p>
          <Button variant="outline" onClick={() => void vehicle.refetch()}>
            {ru.app.vehicles.retry}
          </Button>
        </Alert>
      );
    }
    return <p className="text-sm text-muted-foreground">{ru.app.loading}</p>;
  }

  const shown = vehicle.data;
  const archived = shown.archivedAt !== null;
  const canEdit = permissions.includes('vehicles.edit');
  const canArchive = permissions.includes('vehicles.archive');

  const closeArchive = (outcome: ArchiveOutcome) => {
    setArchiving(null);
    if (outcome.kind === 'archived') vehicleChanged(queryClient, outcome.vehicle);
    if (outcome.kind === 'changed') {
      setChanged(true);
      void vehicle.refetch();
    }
  };

  return (
    <>
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight break-words">{vehicleTitle(shown)}</h1>
        {archived && (
          <p>
            <span className="rounded bg-accent px-1.5 py-0.5 text-xs text-accent-foreground">
              {text.archived}
            </span>
          </p>
        )}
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
                  to="/vehicles/$vehicleId/edit"
                  params={{ vehicleId: shown.id }}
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
      <dl className="grid gap-4 rounded-lg border bg-card p-4">
        {/* The client's name comes only to a user who may see clients, and open their cards. */}
        {shown.clientName !== null && (
          <Detail term={text.client}>
            <Link
              to="/clients/$clientId"
              params={{ clientId: shown.clientId }}
              className="text-link underline-offset-4 hover:underline"
            >
              {shown.clientName}
            </Link>
          </Detail>
        )}
        <Detail term={text.category}>{categoryName(shown.category)}</Detail>
        {shown.vin !== null && (
          <Detail term={text.vin}>
            <span className="font-mono break-all">{shown.vin}</span>
          </Detail>
        )}
        {shown.registration !== null && (
          <Detail term={text.registration}>{shown.registration}</Detail>
        )}
        {shown.engineCc !== null && (
          <Detail term={text.engineCc}>
            {fill(ru.app.vehicles.engineCcValue, { value: formatInteger(shown.engineCc) })}
          </Detail>
        )}
        {shown.color !== null && <Detail term={text.color}>{shown.color}</Detail>}
        {shown.notes !== null && <Detail term={text.notes}>{shown.notes}</Detail>}
      </dl>
      <Readings
        vehicle={shown}
        canAdd={!archived && permissions.includes('readings.create')}
        canLower={permissions.includes('readings.lower')}
        timeZone={timeZone}
      />
      <ArchiveDialog vehicle={archiving} onClose={closeArchive} />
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

/** The readings (VEH-004, VEH-005): the newest of each type, adding one, and the history. */
function Readings({
  vehicle,
  canAdd,
  canLower,
  timeZone,
}: {
  readonly vehicle: Vehicle;
  readonly canAdd: boolean;
  readonly canLower: boolean;
  readonly timeZone: string;
}) {
  const queryClient = useQueryClient();
  const history = useQuery(readingsQuery(vehicle.id));
  const [adding, setAdding] = useState(false);
  const text = ru.app.vehicles.readings;
  const latest = [vehicle.lastMileage, vehicle.lastEngineHours].filter(
    (reading): reading is VehicleReading => reading !== null,
  );

  /** Reads the vehicle, with its newest readings, and its history again, and every list. */
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: vehicleQuery(vehicle.id).queryKey });
    void queryClient.invalidateQueries({ queryKey: readingsQuery(vehicle.id).queryKey });
    void queryClient.invalidateQueries({ queryKey: [...VEHICLES_KEY, 'list'] });
  };

  const close = (outcome: ReadingOutcome) => {
    setAdding(false);
    // After any try, the server may hold a reading the card doesn't show: one whose answer was
    // lost, too.
    if (outcome.kind === 'saved' || outcome.tried) refresh();
  };

  return (
    <section aria-labelledby="vehicle-readings" className="space-y-3">
      <h2 id="vehicle-readings" className="text-lg font-semibold">
        {text.heading}
      </h2>
      {latest.length > 0 ? (
        <ul className="space-y-1">
          {latest.map((reading) => (
            <li key={reading.type} className="flex items-center gap-2">
              <Gauge aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              {latestReadingText(reading)}
            </li>
          ))}
        </ul>
      ) : (
        // After a change of the mileage unit, the readings in the former one are in the history.
        !vehicle.hasMileageReadings && <p className="text-sm text-muted-foreground">{text.none}</p>
      )}
      {canAdd && (
        <Button
          onClick={() => {
            // The dialog weighs the new reading against the history as the server holds it now.
            void history.refetch();
            setAdding(true);
          }}
        >
          {text.add}
        </Button>
      )}
      <History
        history={history.data}
        failed={history.isError}
        onRetry={() => void history.refetch()}
      />
      <ReadingDialog
        open={adding}
        vehicle={vehicle}
        history={history.data}
        timeZone={timeZone}
        canLower={canLower}
        onStale={refresh}
        onClose={close}
      />
    </section>
  );
}

/** The history (VEH-005), newest first: each reading with its date, unit, author and reason. */
function History({
  history,
  failed,
  onRetry,
}: {
  readonly history: readonly VehicleReading[] | undefined;
  readonly failed: boolean;
  readonly onRetry: () => void;
}) {
  const text = ru.app.vehicles.readings;
  if (history === undefined) {
    if (!failed) return <p className="text-sm text-muted-foreground">{ru.app.loading}</p>;
    return (
      <Alert variant="destructive" className="space-y-3">
        <p>{text.historyFailed}</p>
        <Button variant="outline" onClick={onRetry}>
          {ru.app.vehicles.retry}
        </Button>
      </Alert>
    );
  }
  if (history.length === 0) return null;
  return (
    <div className="space-y-2">
      <h3 id="reading-history" className="font-medium">
        {text.history}
      </h3>
      <ul aria-labelledby="reading-history" className="divide-y rounded-lg border bg-card">
        {history.map((reading) => (
          <li key={reading.id} className="grid gap-1 px-4 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <span className="font-medium">
                {fill(text.entry, {
                  type: readingTypeName(reading.type),
                  value: formatReading(reading.value, reading.unit),
                })}
              </span>
              <span className="text-sm text-muted-foreground">
                {formatCalendarDate(reading.takenOn)}
              </span>
            </div>
            <p className="text-sm break-words text-muted-foreground">
              {fill(text.author, { name: reading.authorName })}
            </p>
            {reading.reason !== null && (
              <p className="text-sm break-words whitespace-pre-line">
                {fill(text.reason, { reason: reading.reason })}
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
