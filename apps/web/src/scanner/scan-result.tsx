import type { ScanResolveResponse } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { buttonClasses } from '@motoservice/ui';
import { useMutation, type UseMutationResult } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useRouter } from '@tanstack/react-router';
import { Plus, ScanBarcode, X } from 'lucide-react';
import { useId, useState } from 'react';
import { ServerResponseError, ServerUnreachableError } from '../api/client.ts';
import { resolveScan } from '../api/scan.ts';
import { useSignedIn } from '../auth/signed-in.ts';

type Resolution = UseMutationResult<ScanResolveResponse, Error, string>;

type ScanMatch = ScanResolveResponse['matches'][number];

/** The kind of record a vehicle is in a scan's matches (packages/contracts, scan.ts). */
const VEHICLE = 'vehicle';

/**
 * Pages whose input leaving them would drop: the forms that create and edit records, a service's
 * page, which is its form (docs/modules/services.md, Web), and the print details' page
 * (docs/modules/work-orders.md, Web).
 */
const FORM_PAGE = /\/(?:new|edit)$|^\/settings\/services\/[^/]+$|^\/settings\/print-details$/;

function isFormPage(pathname: string): boolean {
  return FORM_PAGE.test(pathname);
}

/**
 * The last code scanned on the page, and what the server says it refers to. A code that names one
 * vehicle, by its workshop label or its VIN, opens it (docs/modules/vehicles.md, Scanning), unless
 * that would drop what the user is typing: on a form, or with a dialog open, the banner offers it.
 */
export function useScanResolution() {
  const navigate = useNavigate();
  const router = useRouter();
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
          const typing =
            isFormPage(router.state.location.pathname) ||
            document.querySelector('dialog[open]') !== null;
          if (typing) return;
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
  const onForm = useLocation({ select: (location) => isFormPage(location.pathname) });
  if (resolution.isError) {
    return <p className="text-destructive">{errorMessage(resolution.error)}</p>;
  }
  if (resolution.data === undefined) {
    return <p className="text-muted-foreground">{ru.app.scan.searching}</p>;
  }
  if (resolution.data.matches.length === 0) {
    // A VIN no vehicle has may be a new one's (architecture §14). Not over a form, which leaving
    // would drop what was typed: the new vehicle's too, which would open anew, empty.
    const offer =
      resolution.data.kind === 'vin' && session.permissions.includes('vehicles.create') && !onForm;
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
    <ul className="space-y-2">
      {resolution.data.matches.map((match) => (
        <li key={`${match.entity}:${match.id}`}>
          <Match match={match} onOpen={onDismiss} />
        </li>
      ))}
    </ul>
  );
}

/** A match, with «Open» where the page has a card for it: a vehicle's. */
function Match({ match, onOpen }: { readonly match: ScanMatch; readonly onOpen: () => void }) {
  const titleId = useId();
  if (match.entity !== VEHICLE) return <span className="break-words">{match.title}</span>;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span id={titleId} className="break-words">
        {match.title}
      </span>
      <Link
        to="/vehicles/$vehicleId"
        params={{ vehicleId: match.id }}
        aria-describedby={titleId}
        onClick={onOpen}
        className={buttonClasses('outline')}
      >
        {ru.app.scan.open}
      </Link>
    </span>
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
