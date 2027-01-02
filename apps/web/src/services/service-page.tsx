import type { Service } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { Alert, Button } from '@motoservice/ui';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Archive, ArchiveRestore, ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { isRefusal } from '../api/client.ts';
import { restoreService, SERVICES_KEY, serviceQuery } from '../api/services.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { usePathParam } from '../routes/route-params.ts';
import { ArchiveDialog, type ArchiveOutcome } from './archive-dialog.tsx';
import { ServiceDetails, ServiceForm } from './service-form.tsx';
import { workshopCurrency } from './service-text.ts';

/**
 * What changing a service leaves: its page as the server answered, and the list and the
 * categories read again, which a change of its name, category, price or archive may move.
 */
export function serviceChanged(queryClient: QueryClient, service: Service): void {
  queryClient.setQueryData(serviceQuery(service.id).queryKey, service);
  void queryClient.invalidateQueries({ queryKey: [...SERVICES_KEY, 'list'] });
  void queryClient.invalidateQueries({ queryKey: [...SERVICES_KEY, 'categories'] });
}

/** A new service: the form, then the new service's page once the server has saved it. */
export function NewServicePage() {
  const { session } = useSignedIn();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const saved = (service: Service) => {
    serviceChanged(queryClient, service);
    // In place of the form, so that Back leads to the list rather than to the form, emptied.
    void navigate({
      to: '/settings/services/$serviceId',
      params: { serviceId: service.id },
      replace: true,
    });
  };
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">
        {ru.app.services.form.createHeading}
      </h1>
      {session.permissions.includes('services.create') ? (
        <ServiceForm onSaved={saved} onCancel={() => void navigate({ to: '/settings/services' })} />
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.services.form.noCreatePermission}</p>
      )}
    </div>
  );
}

/**
 * A service's page (docs/modules/services.md, Web), which a row of the list opens: its form for a
 * user who may edit it, else its fields read-only, and archiving and restoring it. An archived
 * service's page offers only restoring it.
 */
export function ServicePage() {
  const serviceId = usePathParam('serviceId');
  const { session } = useSignedIn();
  return (
    <div className="max-w-3xl space-y-4">
      <Link
        to="/settings/services"
        className="inline-flex h-11 items-center gap-2 text-sm text-link underline-offset-4 hover:underline"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        {ru.app.services.card.back}
      </Link>
      {session.permissions.includes('services.read') ? (
        // The router keeps this page when only the service changes, as on Back: a page of its own
        // for each, so that nothing open on one, such as a form or a dialog, goes on over another.
        <Card
          key={serviceId}
          serviceId={serviceId}
          permissions={session.permissions}
          currency={workshopCurrency(session)}
        />
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.services.noPermission}</p>
      )}
    </div>
  );
}

function Card({
  serviceId,
  permissions,
  currency,
}: {
  readonly serviceId: string;
  readonly permissions: readonly string[];
  readonly currency: string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Read again only when the page asks: a refresh meanwhile would move the ground under the form.
  const service = useQuery({
    ...serviceQuery(serviceId),
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  // Each save, reload, archive and restore starts the form over, from the service as it is now.
  const [generation, setGeneration] = useState(0);
  const [justSaved, setJustSaved] = useState(false);
  const [archiving, setArchiving] = useState<Service | null>(null);
  const [changed, setChanged] = useState(false);
  const text = ru.app.services.card;

  const startOver = (saved: boolean) => {
    setJustSaved(saved);
    setGeneration((previous) => previous + 1);
  };

  /** Someone else changed the service since the page read it: the page shows it as it is now. */
  const readAgain = () => {
    setChanged(true);
    void service.refetch().then((reread) => {
      if (reread.isSuccess) startOver(false);
    });
  };

  const restoring = useMutation({
    mutationFn: restoreService,
    onMutate: () => setChanged(false),
    onSuccess: (restored) => {
      serviceChanged(queryClient, restored);
      startOver(false);
    },
    onError: (error) => {
      if (isRefusal(error, 'CONFLICT')) readAgain();
    },
  });

  if (service.data === undefined) {
    if (service.isError) {
      if (isRefusal(service.error, 'NOT_FOUND')) {
        return <p className="text-sm text-muted-foreground">{text.notFound}</p>;
      }
      return (
        <Alert variant="destructive" className="space-y-3">
          <p>{text.loadFailed}</p>
          <Button variant="outline" onClick={() => void service.refetch()}>
            {ru.app.services.retry}
          </Button>
        </Alert>
      );
    }
    return <p className="text-sm text-muted-foreground">{ru.app.loading}</p>;
  }

  const shown = service.data;
  const archived = shown.archivedAt !== null;
  const canEdit = permissions.includes('services.edit');
  const canArchive = permissions.includes('services.archive');

  const closeArchive = (outcome: ArchiveOutcome) => {
    setArchiving(null);
    if (outcome.kind === 'archived') {
      serviceChanged(queryClient, outcome.service);
      startOver(false);
    }
    if (outcome.kind === 'changed') readAgain();
  };

  return (
    <>
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight break-words">{shown.name}</h1>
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
        <Alert variant="destructive">
          {isRefusal(restoring.error, 'SERVICE_NAME_TAKEN')
            ? text.restoreTaken
            : text.restoreFailed}
        </Alert>
      )}
      {canArchive && (
        <div className="flex flex-wrap gap-2">
          {archived ? (
            <Button disabled={restoring.isPending} onClick={() => restoring.mutate(shown)}>
              <ArchiveRestore aria-hidden="true" />
              {restoring.isPending ? text.restoring : text.restore}
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                setChanged(false);
                setArchiving(shown);
              }}
            >
              <Archive aria-hidden="true" />
              {text.archive}
            </Button>
          )}
        </div>
      )}
      {!archived && canEdit ? (
        <ServiceForm
          key={generation}
          service={shown}
          justSaved={justSaved}
          onSaved={(saved) => {
            serviceChanged(queryClient, saved);
            startOver(true);
          }}
          onCancel={() => void navigate({ to: '/settings/services' })}
          onReload={async () => {
            const reloaded = await service.refetch();
            if (!reloaded.isSuccess) return false;
            startOver(false);
            return true;
          }}
        />
      ) : (
        <ServiceDetails service={shown} currency={currency} />
      )}
      <ArchiveDialog service={archiving} onClose={closeArchive} />
    </>
  );
}
