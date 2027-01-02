import { ru } from '@motoservice/i18n';
import { Button, Field, Input } from '@motoservice/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { clientPickerQuery } from '../api/clients.ts';
import { useSettled } from '../routes/use-settled.ts';

/** How long the search waits after the last key before it asks the server. */
const SEARCH_DELAY_MS = 300;

/** The client a vehicle belongs to, as the picker shows it once chosen. */
export interface PickedClient {
  readonly id: string;
  /** Null for the current client of a vehicle whose user may not see clients. */
  readonly name: string | null;
  readonly phone: string | null;
}

/**
 * The vehicle form's client field (docs/modules/vehicles.md, Web): the client chosen, or a search
 * by name or phone among the active clients, which needs clients.read. ERROR says what is wrong
 * with the choice, such as a client archived meanwhile. DISABLED keeps the choice as it is, such
 * as while the form saves.
 */
export function ClientPicker({
  value,
  onChange,
  canSearch,
  disabled = false,
  error,
}: {
  readonly value: PickedClient | null;
  readonly onChange: (client: PickedClient | null) => void;
  readonly canSearch: boolean;
  readonly disabled?: boolean;
  readonly error?: string;
}) {
  const text = ru.app.vehicles.form;
  const [typed, setTyped] = useState('');
  const wanted = typed.trim();
  // The server is asked once the typing pauses.
  const query = useSettled(wanted, SEARCH_DELAY_MS);
  const search = useRef<HTMLInputElement>(null);
  // The user asked to choose another: the search takes the focus once it shows.
  const focusSearch = useRef(false);

  useEffect(() => {
    if (!focusSearch.current || value !== null) return;
    focusSearch.current = false;
    search.current?.focus();
  }, [value]);

  const found = useQuery({
    ...clientPickerQuery(query),
    enabled: canSearch && value === null && query !== '',
    // The clients found so far stay while the next search runs, rather than a blank list.
    placeholderData: keepPreviousData,
  });
  const clients = wanted === '' || query === '' ? undefined : found.data;

  const pick = (client: PickedClient) => {
    setTyped('');
    onChange({ id: client.id, name: client.name, phone: client.phone });
  };

  // Enter picks the first client found for what is typed, rather than submitting the form
  // without one; never one found for what was typed before.
  const enter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const first = query === wanted && !found.isPlaceholderData ? clients?.items[0] : undefined;
    if (first !== undefined) pick(first);
  };

  if (value === null && !canSearch) {
    // Nothing to choose with, so no control for a label to name: the field says why.
    return (
      <div className="grid gap-2">
        <p className="text-sm font-medium">{text.client}</p>
        <p className="text-sm text-muted-foreground">{text.clientNoPermission}</p>
        {error !== undefined && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <Field label={text.client} error={error}>
      {(control) =>
        value !== null ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border bg-card px-3 py-2">
            <output
              {...control}
              className="flex min-w-0 flex-1 basis-40 flex-wrap items-baseline gap-x-2"
            >
              <span className="font-medium break-words">{value.name ?? text.clientHidden}</span>
              {value.phone !== null && (
                <span className="text-sm break-words text-muted-foreground">{value.phone}</span>
              )}
            </output>
            {canSearch && (
              <Button
                variant="outline"
                disabled={disabled}
                onClick={() => {
                  focusSearch.current = true;
                  onChange(null);
                }}
              >
                {text.clientChange}
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <Input
              {...control}
              ref={search}
              type="search"
              placeholder={text.clientSearch}
              value={typed}
              readOnly={disabled}
              autoComplete="off"
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={enter}
            />
            {wanted !== '' &&
              (clients !== undefined ? (
                clients.items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{text.clientNone}</p>
                ) : (
                  <>
                    <ul
                      aria-label={text.clientResults}
                      className="max-h-64 divide-y overflow-y-auto rounded-lg border bg-card"
                    >
                      {clients.items.map((client) => (
                        <li key={client.id}>
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => pick(client)}
                            className="flex min-h-11 w-full flex-wrap items-baseline gap-x-3 px-3 py-2 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2"
                          >
                            <span className="font-medium break-words">{client.name}</span>
                            {client.phone !== null && (
                              <span className="text-sm break-words text-muted-foreground">
                                {client.phone}
                              </span>
                            )}
                          </button>
                        </li>
                      ))}
                    </ul>
                    {clients.nextCursor !== null && (
                      <p className="text-sm text-muted-foreground">{text.clientMore}</p>
                    )}
                  </>
                )
              ) : found.isError ? (
                <p className="text-sm text-destructive">{text.clientSearchFailed}</p>
              ) : (
                <p className="text-sm text-muted-foreground">{ru.app.loading}</p>
              ))}
          </div>
        )
      }
    </Field>
  );
}
