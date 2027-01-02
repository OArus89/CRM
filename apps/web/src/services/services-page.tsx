import type { Service } from '@motoservice/contracts';
import { nameKey, SERVICE_NAME_MAX_LENGTH } from '@motoservice/domain';
import { ru } from '@motoservice/i18n';
import { Alert, Button, buttonClasses, Checkbox, Input, Select } from '@motoservice/ui';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Plus, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { serviceCategoriesQuery, servicesQuery } from '../api/services.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { RefreshFailed, RowList } from '../lists/row-list.tsx';
import { useRowsRead, type RowsRead } from '../lists/rows-read.ts';
import { useSearchParams } from '../routes/route-params.ts';
import { useSettled } from '../routes/use-settled.ts';
import { priceWithUnit, workshopCurrency } from './service-text.ts';

/** How long the search waits after the last key before it asks the server. */
const SEARCH_DELAY_MS = 300;

/** What the list's address holds: the search, the category and the archive switch. */
export interface ServicesSearch {
  readonly q?: string;
  readonly category?: string;
  readonly archived?: true;
}

/** Reads the list's address, whatever a user typed into it. */
export function servicesSearch(search: Record<string, unknown>): ServicesSearch {
  const text = (value: unknown): string =>
    typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  const q = text(search.q);
  const category = text(search.category);
  return {
    ...(q !== '' && { q }),
    ...(category !== '' && { category }),
    ...((search.archived === true || search.archived === 'true') && { archived: true }),
  };
}

/**
 * Settings → the price list (docs/modules/services.md, Web): the services, with the search by
 * name or category, the category filter, the archive switch and the new-service button. The
 * server allows the list only with services.read.
 */
export function ServicesPage() {
  const { session } = useSignedIn();
  const canRead = session.permissions.includes('services.read');
  const canCreate = session.permissions.includes('services.create');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{ru.app.services.heading}</h1>
        {canCreate && (
          <Link to="/settings/services/new" className={buttonClasses()}>
            <Plus aria-hidden="true" />
            {ru.app.services.create}
          </Link>
        )}
      </div>
      {canRead ? (
        <ServiceList currency={workshopCurrency(session)} />
      ) : (
        <p className="text-sm text-muted-foreground">{ru.app.services.noPermission}</p>
      )}
    </div>
  );
}

function ServiceList({ currency }: { readonly currency: string }) {
  const search = useSearchParams(servicesSearch);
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

  // The address follows every key, so that Back from a service's page brings back exactly what
  // was typed; the server is asked once the typing pauses.
  const type = (text: string) => {
    setTyped(text);
    const wanted = text.trim();
    if (wanted === pushed.current) return;
    pushed.current = wanted;
    void navigate({
      to: '/settings/services',
      search: (previous: ServicesSearch) => ({
        ...previous,
        q: wanted === '' ? undefined : wanted,
      }),
      replace: true,
    });
  };
  const asked = useSettled(query, SEARCH_DELAY_MS);

  const services = useInfiniteQuery({
    ...servicesQuery(asked, search.category, archived),
    // The rows found so far stay while the next search runs, rather than a blank list.
    placeholderData: keepPreviousData,
  });
  const read = useRowsRead(services);
  const text = ru.app.services;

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
            // The longest query the server takes (packages/contracts, services.ts).
            maxLength={SERVICE_NAME_MAX_LENGTH}
            onChange={(event) => type(event.target.value)}
            className="pl-9"
          />
        </div>
        <CategoryFilter
          selected={search.category}
          onSelect={(category) =>
            void navigate({
              to: '/settings/services',
              search: (previous: ServicesSearch) => ({ ...previous, category }),
            })
          }
        />
        <label className="flex h-11 items-center gap-2 text-sm">
          <Checkbox
            checked={archived}
            onChange={(event) =>
              void navigate({
                to: '/settings/services',
                search: (previous: ServicesSearch) => ({
                  ...previous,
                  archived: event.target.checked ? true : undefined,
                }),
              })
            }
          />
          {text.archive}
        </label>
      </div>
      {services.data !== undefined ? (
        <>
          {read.failed && (
            <RefreshFailed
              message={text.refreshFailed}
              retry={text.retry}
              onRetry={() => void services.refetch()}
            />
          )}
          <Rows
            services={services.data.pages.flatMap((page) => page.items)}
            read={read}
            currency={currency}
          >
            {asked !== '' || search.category !== undefined
              ? text.notFound
              : archived
                ? text.emptyArchive
                : text.empty}
          </Rows>
          {services.isFetchNextPageError && <Alert variant="destructive">{text.loadFailed}</Alert>}
          {services.hasNextPage && (
            <Button
              variant="outline"
              disabled={!read.canShowMore}
              onClick={() => void services.fetchNextPage()}
            >
              {services.isFetchingNextPage ? ru.app.loading : text.more}
            </Button>
          )}
        </>
      ) : services.isError ? (
        <Alert variant="destructive" className="space-y-3">
          <p>{text.loadFailed}</p>
          <Button variant="outline" onClick={() => void services.refetch()}>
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
 * The category filter: every category, or one of those in use. One in the address that isn't in
 * use, or not yet known, is a choice too, so that the filter shows what the list is filtered by.
 */
function CategoryFilter({
  selected,
  onSelect,
}: {
  readonly selected: string | undefined;
  readonly onSelect: (category: string | undefined) => void;
}) {
  const categories = useQuery(serviceCategoriesQuery());
  const known = categories.data ?? [];
  // The server finds a category in any case and spacing: the one in use that it finds is chosen.
  const chosen =
    selected === undefined
      ? ''
      : (known.find((category) => nameKey(category) === nameKey(selected)) ?? selected);
  const options = chosen === '' || known.includes(chosen) ? known : [chosen, ...known];
  return (
    <Select
      aria-label={ru.app.services.categoryFilter}
      value={chosen}
      onChange={(event) => onSelect(event.target.value === '' ? undefined : event.target.value)}
      className="w-auto max-w-full min-w-0 flex-1 basis-48 sm:flex-none"
    >
      <option value="">{ru.app.services.allCategories}</option>
      {options.map((category) => (
        <option key={category} value={category}>
          {category}
        </option>
      ))}
    </Select>
  );
}

/**
 * The services found, or EMPTY's text when there are none. While the server is asked for the rows,
 * as for another search or after a change, the ones shown stay, dimmed; so they do once reading
 * them again has failed, as READ says. A row shows the name, the category and the price with its
 * unit in a line; at 360 px, as a card, the name above the other two.
 */
function Rows({
  services,
  read,
  currency,
  children: empty,
}: {
  readonly services: readonly Service[];
  readonly read: RowsRead;
  readonly currency: string;
  readonly children: string;
}) {
  if (services.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">{read.placeholder ? ru.app.loading : empty}</p>
    );
  }
  return (
    <RowList label={ru.app.services.listLabel} read={read}>
      {services.map((service) => (
        <li key={service.id}>
          <Link
            to="/settings/services/$serviceId"
            params={{ serviceId: service.id }}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 px-4 py-3 transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,12rem)_auto]"
          >
            <span className="col-span-2 font-medium break-words sm:col-span-1">{service.name}</span>
            <span className="text-sm break-words text-muted-foreground">{service.category}</span>
            <span className="text-right text-sm whitespace-nowrap">
              {priceWithUnit(service, currency)}
            </span>
          </Link>
        </li>
      ))}
    </RowList>
  );
}
