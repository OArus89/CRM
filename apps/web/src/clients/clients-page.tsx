import type { Client } from '@motoservice/contracts';
import { CLIENT_NAME_MAX_LENGTH } from '@motoservice/domain';
import { plural, ru } from '@motoservice/i18n';
import { Alert, Button, buttonClasses, Checkbox, cn, Input } from '@motoservice/ui';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Plus, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { clientsQuery } from '../api/clients.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { useSearchParams } from '../routes/route-params.ts';

/** How long the search waits after the last key before it asks the server. */
const SEARCH_DELAY_MS = 300;

/** What the list's address holds: the search and the archive switch, kept across visits. */
export interface ClientsSearch {
  readonly q?: string;
  readonly archived?: true;
}

/** Reads the list's address, whatever a user typed into it. */
export function clientsSearch(search: Record<string, unknown>): ClientsSearch {
  const { q, archived } = search;
  const text = typeof q === 'string' || typeof q === 'number' ? String(q).trim() : '';
  return {
    ...(text !== '' && { q: text }),
    ...((archived === true || archived === 'true') && { archived: true }),
  };
}

/**
 * The clients section (docs/modules/clients.md, Web): the list, with its search by name or phone,
 * the archive switch and the new-client button. The server allows the list only with clients.read.
 */
export function ClientsPage() {
  const { session } = useSignedIn();
  const canRead = session.permissions.includes('clients.read');
  const canCreate = session.permissions.includes('clients.create');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{ru.app.clients.heading}</h1>
        {canCreate && (
          <Link to="/clients/new" className={buttonClasses()}>
            <Plus aria-hidden="true" />
            {ru.app.clients.create}
          </Link>
        )}
      </div>
      {canRead ? (
        <ClientList />
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.clients.noPermission}</p>
      )}
    </div>
  );
}

function ClientList() {
  const search = useSearchParams(clientsSearch);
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

  // The address follows every key, so that Back from a client's card brings back exactly what was
  // typed; the server is asked once the typing pauses.
  const type = (text: string) => {
    setTyped(text);
    const wanted = text.trim();
    if (wanted === pushed.current) return;
    pushed.current = wanted;
    void navigate({
      to: '/clients',
      search: (previous: ClientsSearch) => ({ ...previous, q: wanted === '' ? undefined : wanted }),
      replace: true,
    });
  };
  const asked = useSettled(query, SEARCH_DELAY_MS);

  const clients = useInfiniteQuery({
    ...clientsQuery(asked, archived),
    // The rows found so far stay while the next search runs, rather than a blank list.
    placeholderData: keepPreviousData,
  });
  const text = ru.app.clients;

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
            maxLength={CLIENT_NAME_MAX_LENGTH}
            onChange={(event) => type(event.target.value)}
            className="pl-9"
          />
        </div>
        <label className="flex h-11 items-center gap-2 text-sm">
          <Checkbox
            checked={archived}
            onChange={(event) =>
              void navigate({
                to: '/clients',
                search: (previous: ClientsSearch) => ({
                  ...previous,
                  archived: event.target.checked ? true : undefined,
                }),
              })
            }
          />
          {text.archive}
        </label>
      </div>
      {clients.data !== undefined ? (
        <>
          <Rows
            clients={clients.data.pages.flatMap((page) => page.items)}
            stale={clients.isPlaceholderData}
          >
            {asked !== '' ? text.notFound : archived ? text.emptyArchive : text.empty}
          </Rows>
          {clients.isFetchNextPageError && <Alert variant="destructive">{text.loadFailed}</Alert>}
          {clients.hasNextPage && (
            <Button
              variant="outline"
              disabled={clients.isFetchingNextPage}
              onClick={() => void clients.fetchNextPage()}
            >
              {clients.isFetchingNextPage ? ru.app.loading : text.more}
            </Button>
          )}
        </>
      ) : clients.isError ? (
        <Alert variant="destructive" className="space-y-3">
          <p>{text.loadFailed}</p>
          <Button variant="outline" onClick={() => void clients.refetch()}>
            {text.retry}
          </Button>
        </Alert>
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.loading}</p>
      )}
    </div>
  );
}

/** VALUE once it has stayed the same for DELAY milliseconds; at first, VALUE as it is. */
function useSettled<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

/**
 * The clients found, or EMPTY's text when there are none. STALE ones were found for the search
 * before, and stay, dimmed, until the server answers this one.
 */
function Rows({
  clients,
  stale,
  children: empty,
}: {
  readonly clients: readonly Client[];
  readonly stale: boolean;
  readonly children: string;
}) {
  if (clients.length === 0) {
    return <p className="text-sm text-muted-foreground">{stale ? ru.app.loading : empty}</p>;
  }
  return (
    <ul
      aria-label={ru.app.clients.listLabel}
      aria-busy={stale}
      className={cn('divide-y rounded-lg border bg-card transition-opacity', stale && 'opacity-60')}
    >
      {clients.map((client) => (
        <li key={client.id}>
          <Link
            to="/clients/$clientId"
            params={{ clientId: client.id }}
            className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2"
          >
            <span className="flex min-w-0 flex-1 basis-56 flex-wrap items-center gap-x-2 font-medium">
              <span className="min-w-0 break-words">{client.name}</span>
              {client.type === 'organization' && (
                <span className="rounded bg-accent px-1.5 py-0.5 text-xs font-normal text-accent-foreground">
                  {ru.app.clients.organization}
                </span>
              )}
            </span>
            {client.phone !== null && (
              <span className="text-sm break-words text-muted-foreground">{client.phone}</span>
            )}
            <span className="text-sm text-muted-foreground">
              {plural(client.vehicleCount, ru.app.clients.vehicleCount)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
