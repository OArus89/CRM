import type { Vehicle, VehicleReading } from '@motoservice/contracts';
import { VEHICLE_MAKE_MAX_LENGTH } from '@motoservice/domain';
import { formatReading, ru } from '@motoservice/i18n';
import { Alert, Button, buttonClasses, Checkbox, Input } from '@motoservice/ui';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Plus, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { vehiclesQuery } from '../api/vehicles.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { RefreshFailed, RowList } from '../lists/row-list.tsx';
import { useRowsRead, type RowsRead } from '../lists/rows-read.ts';
import { useSearchParams } from '../routes/route-params.ts';
import { useSettled } from '../routes/use-settled.ts';
import { vehicleTitle } from './vehicle-text.ts';

/** How long the search waits after the last key before it asks the server. */
const SEARCH_DELAY_MS = 300;

/** What the list's address holds: the search and the archive switch, kept across visits. */
export interface VehiclesSearch {
  readonly q?: string;
  readonly archived?: true;
}

/** Reads the list's address, whatever a user typed into it. */
export function vehiclesSearch(search: Record<string, unknown>): VehiclesSearch {
  const { q, archived } = search;
  const text = typeof q === 'string' || typeof q === 'number' ? String(q).trim() : '';
  return {
    ...(text !== '' && { q: text }),
    ...((archived === true || archived === 'true') && { archived: true }),
  };
}

/**
 * The vehicles section (docs/modules/vehicles.md, Web): the list, with its search by VIN,
 * registration number, make or model, the archive switch and the button that adds a vehicle. The
 * server allows the list only with vehicles.read.
 */
export function VehiclesPage() {
  const { session } = useSignedIn();
  const canRead = session.permissions.includes('vehicles.read');
  const canCreate = session.permissions.includes('vehicles.create');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{ru.app.vehicles.heading}</h1>
        {canCreate && (
          <Link to="/vehicles/new" className={buttonClasses()}>
            <Plus aria-hidden="true" />
            {ru.app.vehicles.create}
          </Link>
        )}
      </div>
      {canRead ? (
        <VehicleList />
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.vehicles.noPermission}</p>
      )}
    </div>
  );
}

function VehicleList() {
  const search = useSearchParams(vehiclesSearch);
  const navigate = useNavigate();
  const query = search.q ?? '';
  const archived = search.archived === true;
  const [typed, setTyped] = useState(query);
  // The query this page last put in the address: another one came from Back or a link.
  const pushed = useRef(query);

  useEffect(() => {
    if (query === pushed.current) return;
    pushed.current = query;
    setTyped(query);
  }, [query]);

  // The address follows every key, so that Back from a vehicle's card brings back exactly what
  // was typed; the server is asked once the typing pauses.
  const type = (text: string) => {
    setTyped(text);
    const wanted = text.trim();
    if (wanted === pushed.current) return;
    pushed.current = wanted;
    void navigate({
      to: '/vehicles',
      search: (previous: VehiclesSearch) => ({
        ...previous,
        q: wanted === '' ? undefined : wanted,
      }),
      replace: true,
    });
  };
  const asked = useSettled(query, SEARCH_DELAY_MS);

  const vehicles = useInfiniteQuery({
    ...vehiclesQuery(asked, archived),
    // The rows found so far stay while the next search runs, rather than a blank list.
    placeholderData: keepPreviousData,
  });
  const read = useRowsRead(vehicles);
  const text = ru.app.vehicles;

  return (
    <div className="max-w-3xl space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="relative min-w-0 flex-1 basis-64">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label={text.search}
            placeholder={text.search}
            value={typed}
            // The longest query the server takes (packages/contracts, vehicles.ts).
            maxLength={VEHICLE_MAKE_MAX_LENGTH}
            onChange={(event) => type(event.target.value)}
            className="pl-9"
          />
        </div>
        <label className="flex h-11 items-center gap-2 text-sm">
          <Checkbox
            checked={archived}
            onChange={(event) =>
              void navigate({
                to: '/vehicles',
                search: (previous: VehiclesSearch) => ({
                  ...previous,
                  archived: event.target.checked ? true : undefined,
                }),
              })
            }
          />
          {text.archive}
        </label>
      </div>
      {vehicles.data !== undefined ? (
        <>
          {read.failed && (
            <RefreshFailed
              message={text.refreshFailed}
              retry={text.retry}
              onRetry={() => void vehicles.refetch()}
            />
          )}
          <Rows vehicles={vehicles.data.pages.flatMap((page) => page.items)} read={read}>
            {asked !== '' ? text.notFound : archived ? text.emptyArchive : text.empty}
          </Rows>
          {vehicles.isFetchNextPageError && <Alert variant="destructive">{text.loadFailed}</Alert>}
          {vehicles.hasNextPage && (
            <Button
              variant="outline"
              disabled={!read.canShowMore}
              onClick={() => void vehicles.fetchNextPage()}
            >
              {vehicles.isFetchingNextPage ? ru.app.loading : text.more}
            </Button>
          )}
        </>
      ) : vehicles.isError ? (
        <Alert variant="destructive" className="space-y-3">
          <p>{text.loadFailed}</p>
          <Button variant="outline" onClick={() => void vehicles.refetch()}>
            {text.retry}
          </Button>
        </Alert>
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.loading}</p>
      )}
    </div>
  );
}

/**
 * The vehicles found, or EMPTY's text when there are none. While the server is asked for the rows,
 * as for another search or after a change, the ones shown stay, dimmed; so they do once reading
 * them again has failed, as READ says. A row shows the make, model and year, the registration
 * number, the VIN, the client and the newest readings; at 360 px its parts wrap into a card.
 */
function Rows({
  vehicles,
  read,
  children: empty,
}: {
  readonly vehicles: readonly Vehicle[];
  readonly read: RowsRead;
  readonly children: string;
}) {
  if (vehicles.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">{read.placeholder ? ru.app.loading : empty}</p>
    );
  }
  return (
    <RowList label={ru.app.vehicles.listLabel} read={read}>
      {vehicles.map((vehicle) => {
        const latest = [vehicle.lastMileage, vehicle.lastEngineHours].filter(
          (reading): reading is VehicleReading => reading !== null,
        );
        return (
          <li key={vehicle.id}>
            <Link
              to="/vehicles/$vehicleId"
              params={{ vehicleId: vehicle.id }}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2"
            >
              <span className="min-w-0 flex-1 basis-56 font-medium break-words">
                {vehicleTitle(vehicle)}
              </span>
              {vehicle.registration !== null && (
                <span className="text-sm break-words text-muted-foreground">
                  {vehicle.registration}
                </span>
              )}
              {vehicle.vin !== null && (
                <span className="font-mono text-sm break-all text-muted-foreground">
                  {vehicle.vin}
                </span>
              )}
              {vehicle.clientName !== null && (
                <span className="text-sm break-words text-muted-foreground">
                  {vehicle.clientName}
                </span>
              )}
              {latest.map((reading) => (
                <span key={reading.type} className="text-sm text-muted-foreground">
                  {formatReading(reading.value, reading.unit)}
                </span>
              ))}
            </Link>
          </li>
        );
      })}
    </RowList>
  );
}
