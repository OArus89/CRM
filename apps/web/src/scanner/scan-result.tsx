import type { ScanResolveResponse } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { buttonClasses } from '@motoservice/ui';
import { useMutation, type UseMutationResult } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Plus, ScanBarcode, X } from 'lucide-react';
import { useState } from 'react';
import { ServerResponseError, ServerUnreachableError } from '../api/client.ts';
import { resolveScan } from '../api/scan.ts';
import { useSignedIn } from '../auth/signed-in.ts';

type Resolution = UseMutationResult<ScanResolveResponse, Error, string>;

type ScanMatch = ScanResolveResponse['matches'][number];

/** The kind of record a vehicle is in a scan's matches (packages/contracts, scan.ts). */
const VEHICLE = 'vehicle';

/**
 * The last code scanned on the page, and what the server says it refers to. A code that names one
 * vehicle, by its workshop label or its VIN, opens it (docs/modules/vehicles.md, Scanning).
 */
export function useScanResolution() {
  const navigate = useNavigate();
  const [code, setCode] = useState<string | null>(null);
  const resolution = useMutation({ mutationFn: resolveScan });
  const dismiss = () => {
    setCode(null);
    resolution.reset();
  };
  return {
    code,
    resolution,
    resolve: (scanned: string) => {
      setCode(scanned);
      // Only the latest scan's answer acts: an earlier one answered later opens nothing.
      resolution.mutate(scanned, {
        onSuccess: ({ matches }) => {
          const [only, ...others] = matches;
          if (only?.entity !== VEHICLE || others.length > 0) return;
          dismiss();
          void navigate({ to: '/vehicles/$vehicleId', params: { vehicleId: only.id } });
        },
      });
    },
    dismiss,
  };
}

export function ScanResult({
  code,
  resolution,
  onDismiss,
}: {
  readonly code: string;
  readonly resolution: Resolution;
  readonly onDismiss: () => void;
}) {
  const kind = resolution.data?.kind;
  return (
    <section
      role="status"
      aria-label={ru.app.scan.heading}
      className="flex items-start gap-3 rounded-lg border bg-card px-4 py-3 text-sm"
    >
      <ScanBarcode aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-medium">
          {ru.app.scan.heading}
          {kind !== undefined && (
            <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
              {kindLabel(kind)}
            </span>
          )}
        </p>
        <p className="font-mono break-all">{code}</p>
        <Outcome code={code} resolution={resolution} onDismiss={onDismiss} />
      </div>
      <button
        type="button"
        aria-label={ru.app.scan.dismiss}
        onClick={onDismiss}
        className="-m-1 inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
      >
        <X aria-hidden="true" className="size-4" />
      </button>
    </section>
  );
}

function Outcome({
  code,
  resolution,
  onDismiss,
}: {
  readonly code: string;
  readonly resolution: Resolution;
  readonly onDismiss: () => void;
}) {
  const { session } = useSignedIn();
  if (resolution.isError) {
    return <p className="text-destructive">{errorMessage(resolution.error)}</p>;
  }
  if (resolution.data === undefined) {
    return <p className="text-muted-foreground">{ru.app.scan.searching}</p>;
  }
  if (resolution.data.matches.length === 0) {
    // A VIN no vehicle has may be a new one's (architecture §14).
    const offer = resolution.data.kind === 'vin' && session.permissions.includes('vehicles.create');
    return (
      <div className="space-y-2">
        <p className="text-muted-foreground">{ru.app.scan.noMatches}</p>
        {offer && (
          <Link
            to="/vehicles/new"
            search={{ vin: code.trim() }}
            onClick={onDismiss}
            className={buttonClasses('outline')}
          >
            <Plus aria-hidden="true" />
            {ru.app.scan.addVehicle}
          </Link>
        )}
      </div>
    );
  }
  return (
    <ul className="list-inside list-disc">
      {resolution.data.matches.map((match) => (
        <li key={`${match.entity}:${match.id}`}>
          <MatchTitle match={match} onOpen={onDismiss} />
        </li>
      ))}
    </ul>
  );
}

/** A match, as a link to it where the page has one: a vehicle's card. */
function MatchTitle({ match, onOpen }: { readonly match: ScanMatch; readonly onOpen: () => void }) {
  if (match.entity !== VEHICLE) return match.title;
  return (
    <Link
      to="/vehicles/$vehicleId"
      params={{ vehicleId: match.id }}
      onClick={onOpen}
      className="text-link underline-offset-4 hover:underline"
    >
      {match.title}
    </Link>
  );
}

/** An unknown kind, from a newer server, is shown as a barcode (packages/contracts, scan.ts). */
function kindLabel(kind: string): string {
  return Object.hasOwn(ru.app.scan.kinds, kind)
    ? ru.app.scan.kinds[kind as keyof typeof ru.app.scan.kinds]
    : ru.app.scan.kinds.barcode;
}

/** Why the server turned the request away, by error code (packages/contracts, errors.ts). */
const REFUSALS: ReadonlyMap<string, string> = new Map([
  ['DEVICE_NOT_PAIRED', ru.app.scan.unpaired],
  ['UNAUTHENTICATED', ru.app.scan.unauthenticated],
  ['FORBIDDEN', ru.app.scan.forbidden],
]);

function errorMessage(error: Error): string {
  if (error instanceof ServerUnreachableError) return ru.app.connection.lost;
  if (error instanceof ServerResponseError) return REFUSALS.get(error.code) ?? ru.app.scan.failed;
  return ru.app.scan.failed;
}
