import type { Client } from '@motoservice/contracts';
import { ru } from '@motoservice/i18n';
import { Alert, Button } from '@motoservice/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { isRefusal } from '../api/client.ts';
import { clientQuery } from '../api/clients.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { usePathParam } from '../routes/route-params.ts';
import { ClientForm } from './client-form.tsx';
import { clientChanged } from './client-page.tsx';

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

/** A new client: the form, then the new client's card once the server has saved it. */
export function NewClientPage() {
  const { session } = useSignedIn();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const saved = (client: Client) => {
    clientChanged(queryClient, client);
    void navigate({ to: '/clients/$clientId', params: { clientId: client.id } });
  };
  return (
    <FormPage heading={ru.app.clients.form.createHeading}>
      {session.permissions.includes('clients.create') ? (
        <ClientForm onSaved={saved} onCancel={() => void navigate({ to: '/clients' })} />
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.clients.form.noCreatePermission}</p>
      )}
    </FormPage>
  );
}

/** Editing a client: the form, from the client as it was read, then its card once saved. */
export function EditClientPage() {
  const clientId = usePathParam('clientId');
  const { session } = useSignedIn();
  const allowed =
    session.permissions.includes('clients.read') && session.permissions.includes('clients.edit');
  return (
    <FormPage heading={ru.app.clients.form.editHeading}>
      {allowed ? (
        <EditForm clientId={clientId} />
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.clients.form.noEditPermission}</p>
      )}
    </FormPage>
  );
}

function EditForm({ clientId }: { readonly clientId: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Read again only when the user asks: a refresh meanwhile would move the ground under the form.
  const client = useQuery({
    ...clientQuery(clientId),
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  // Each reload starts the form over, from the client as it is now.
  const [generation, setGeneration] = useState(0);
  const toCard = () => void navigate({ to: '/clients/$clientId', params: { clientId } });
  const text = ru.app.clients;

  if (client.data === undefined) {
    if (client.isError) {
      if (isRefusal(client.error, 'NOT_FOUND')) {
        return <p className="text-sm text-muted-foreground">{text.card.notFound}</p>;
      }
      return (
        <Alert variant="destructive" className="max-w-xl space-y-3">
          <p>{text.card.loadFailed}</p>
          <Button variant="outline" onClick={() => void client.refetch()}>
            {text.retry}
          </Button>
        </Alert>
      );
    }
    return <p className="text-sm text-muted-foreground">{ru.app.loading}</p>;
  }
  if (client.data.archivedAt !== null) {
    return (
      <div className="max-w-xl space-y-3">
        <Alert variant="destructive">{text.form.archived}</Alert>
        <Link
          to="/clients/$clientId"
          params={{ clientId }}
          className="text-link underline-offset-4 hover:underline"
        >
          {text.form.toCard}
        </Link>
      </div>
    );
  }
  return (
    <ClientForm
      key={generation}
      client={client.data}
      onSaved={(saved) => {
        clientChanged(queryClient, saved);
        toCard();
      }}
      onCancel={toCard}
      onReload={async () => {
        const reloaded = await client.refetch();
        if (!reloaded.isSuccess) return false;
        setGeneration((previous) => previous + 1);
        return true;
      }}
    />
  );
}
