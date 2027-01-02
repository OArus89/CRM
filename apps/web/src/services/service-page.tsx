import type { Service } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { Alert, Button } from '@motoservice/ui';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Archive, ArchiveRestore, ArrowLeft } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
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
  // Whether this form is still shown. A save that ends after the user left it leaves them where
  // they went, even on another new service's form, whatever its address.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const saved = (service: Service) => {
    serviceChanged(queryClient, service);
    if (!shown.current) return;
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

/**
 * What the page shows: the service as this visit read it, or as a save, an archive or a restore
 * left it; and the generation of its form, which each read again, archive and restore starts
 * afresh.
 */
interface Shown {
  readonly service: Service;
  readonly generation: number;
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
  // Read as the page opens, even with the service in the cache from an earlier visit; then only
  // when the page asks, since a read by itself would move the ground under the form.
  const service = useQuery({
    ...serviceQuery(serviceId),
    refetchOnMount: 'always',
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const [shown, setShown] = useState<Shown | null>(null);
  const [archiving, setArchiving] = useState<Service | null>(null);
  const [changed, setChanged] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const text = ru.app.services.card;

  // The page starts from the first read of this visit that succeeds, never from what an earlier
  // visit left in the cache; after that, only what the page does itself moves it.
  if (shown === null && service.isFetchedAfterMount && service.isSuccess) {
    setShown({ service: service.data, generation: 0 });
  }

  /** The page starts over from NOW, with a form afresh, saying so if CHANGED_MEANWHILE by others. */
  const startOver = (now: Service, changedMeanwhile = false) => {
    setShown((previous) => ({ service: now, generation: (previous?.generation ?? 0) + 1 }));
    setChanged(changedMeanwhile);
  };

  /** Someone else changed the service since the page read it: the page shows it as it is now. */
  const readAgain = () => {
    setChanged(true);
    void service.refetch().then((reread) => {
      if (reread.isSuccess) startOver(reread.data, true);
    });
  };

  const restoring = useMutation({
    mutationFn: restoreService,
    onMutate: () => setChanged(false),
    onSuccess: (restored) => {
      serviceChanged(queryClient, restored);
      startOver(restored);
    },
    onError: (error) => {
      if (isRefusal(error, 'CONFLICT')) readAgain();
    },
  });

  if (shown === null) {
    // Only this visit's read counts: the cache may hold an earlier one's failure, or its copy.
    if (service.isError && service.isFetchedAfterMount) {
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

  const current = shown.service;
  const archived = current.archivedAt !== null;
  const canEdit = permissions.includes('services.edit');
  const canArchive = permissions.includes('services.archive');

  const closeArchive = (outcome: ArchiveOutcome) => {
    setArchiving(null);
    if (outcome.kind === 'archived') {
      serviceChanged(queryClient, outcome.service);
      startOver(outcome.service);
    }
    if (outcome.kind === 'changed') readAgain();
  };

  return (
    <>
      <div className="space-y-2">
        <h1
          ref={heading}
          tabIndex={-1}
          className="text-2xl font-semibold tracking-tight break-words outline-none"
        >
          {current.name}
        </h1>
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
            <Button disabled={restoring.isPending} onClick={() => restoring.mutate(current)}>
              <ArchiveRestore aria-hidden="true" />
              {restoring.isPending ? text.restoring : text.restore}
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                setChanged(false);
                setArchiving(current);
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
          key={shown.generation}
          service={current}
          onSaved={(saved) => {
            serviceChanged(queryClient, saved);
            // The form has started over from it by itself, in place.
            setShown((previous) => previous && { ...previous, service: saved });
            setChanged(false);
          }}
          onCancel={() => void navigate({ to: '/settings/services' })}
          onReload={async () => {
            const reread = await service.refetch();
            if (!reread.isSuccess) return false;
            startOver(reread.data);
            // The button that had the focus goes with the alert it was in: the heading takes it.
            heading.current?.focus();
            return true;
          }}
        />
      ) : (
        <ServiceDetails service={current} currency={currency} />
      )}
      <ArchiveDialog service={archiving} onClose={closeArchive} />
    </>
  );
}
