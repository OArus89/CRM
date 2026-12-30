import type { ScanResolveResponse } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { useMutation, type UseMutationResult } from '@tanstack/react-query';
import { ScanBarcode, X } from 'lucide-react';
import { useState } from 'react';
import { ServerResponseError, ServerUnreachableError } from '../api/client.ts';
import { resolveScan } from '../api/scan.ts';

type Resolution = UseMutationResult<ScanResolveResponse, Error, string>;

/** The last code scanned on the page, and what the server says it refers to. */
export function useScanResolution() {
  const [code, setCode] = useState<string | null>(null);
  const resolution = useMutation({ mutationFn: resolveScan });
  return {
    code,
    resolution,
    resolve: (scanned: string) => {
      setCode(scanned);
      resolution.mutate(scanned);
    },
    dismiss: () => {
      setCode(null);
      resolution.reset();
    },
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
        <Outcome resolution={resolution} />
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

function Outcome({ resolution }: { readonly resolution: Resolution }) {
  if (resolution.isError) {
    return <p className="text-destructive">{errorMessage(resolution.error)}</p>;
  }
  if (resolution.data === undefined) {
    return <p className="text-muted-foreground">{ru.app.scan.searching}</p>;
  }
  if (resolution.data.matches.length === 0) {
    return <p className="text-muted-foreground">{ru.app.scan.noMatches}</p>;
  }
  return (
    <ul className="list-inside list-disc">
      {resolution.data.matches.map((match) => (
        <li key={`${match.entity}:${match.id}`}>{match.title}</li>
      ))}
    </ul>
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
