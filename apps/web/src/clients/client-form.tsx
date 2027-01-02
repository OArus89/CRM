import type { Client, ClientDuplicatesRequest } from '@motoservice/contracts';
import {
  CLIENT_EMAIL_MAX_LENGTH,
  CLIENT_NAME_MAX_LENGTH,
  CLIENT_PHONE_MAX_LENGTH,
  CLIENT_TEXT_MAX_LENGTH,
  CLIENT_TYPES,
  nameKey,
  phoneKey,
  singleLine,
  type ClientType,
} from '@motoservice/domain';
import { ru } from '@motoservice/i18n';
import { Alert, Button, Field, Input, Radio, Textarea } from '@motoservice/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { isRefusal, isTransient, ServerUnreachableError } from '../api/client.ts';
import { clientQuery, createClient, findClientDuplicates, updateClient } from '../api/clients.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { useFirstInvalidFocus } from '../forms/use-first-invalid-focus.ts';
import { DuplicatesDialog, type FoundDuplicates } from './duplicates-dialog.tsx';

/** What the form's fields hold, as typed. */
interface Values {
  readonly type: ClientType;
  readonly name: string;
  readonly phone: string;
  readonly contacts: string;
  readonly email: string;
  readonly address: string;
  readonly notes: string;
}

const EMPTY: Values = {
  type: 'individual',
  name: '',
  phone: '',
  contacts: '',
  email: '',
  address: '',
  notes: '',
};

function valuesOf(client: Client): Values {
  return {
    type: client.type === 'organization' ? 'organization' : 'individual',
    name: client.name,
    phone: client.phone ?? '',
    contacts: client.contacts ?? '',
    email: client.email ?? '',
    address: client.address ?? '',
    notes: client.notes ?? '',
  };
}

const blankAsNull = (text: string): string | null => (text.trim() === '' ? null : text);

/** The fields as the server takes them: the one-line ones cleaned as it cleans them, blank as null. */
function fieldsOf(values: Values) {
  return {
    type: values.type,
    name: singleLine(values.name),
    phone: blankAsNull(singleLine(values.phone)),
    contacts: blankAsNull(values.contacts),
    email: blankAsNull(singleLine(values.email)),
    address: blankAsNull(values.address),
    notes: blankAsNull(values.notes),
  };
}

type Fields = ReturnType<typeof fieldsOf>;

const FIELD_NAMES = Object.keys(fieldsOf(EMPTY)) as (keyof Fields)[];

function sameFields(one: Fields, other: Fields): boolean {
  return FIELD_NAMES.every((name) => one[name] === other[name]);
}

/** The fields AFTER changes from BEFORE: an edit sends only those. */
function changesOf(before: Fields, after: Fields): Partial<Fields> {
  const changes: Partial<Record<keyof Fields, unknown>> = {};
  for (const name of FIELD_NAMES) {
    if (after[name] !== before[name]) changes[name] = after[name];
  }
  return changes as Partial<Fields>;
}

/** Whether CLIENT, as the server has it, holds CHANGES. */
function holds(client: Client, changes: Partial<Fields>): boolean {
  const now = fieldsOf(valuesOf(client));
  return FIELD_NAMES.every((name) => !(name in changes) || changes[name] === now[name]);
}

/** As the server checks an email: something, an @, and something, with no spaces. */
const EMAIL = /^[^\s@]+@[^\s@]+$/;

function problemsOf(values: Values): { readonly name?: string; readonly email?: string } {
  const email = singleLine(values.email);
  return {
    ...(singleLine(values.name) === '' && { name: ru.app.form.required }),
    ...(email !== '' && !EMAIL.test(email) && { email: ru.app.clients.form.emailInvalid }),
  };
}

/**
 * One try at saving FIELDS. Its Idempotency-Key lets the server answer a retry after a lost answer
 * with the client the first try made, so it goes with these fields and no others: other input is
 * another request, and the same input again, even typed anew, is a retry of it
 * (docs/modules/clients.md, Retries).
 */
interface Attempt {
  readonly fields: Fields;
  readonly key: string;
  /** The user chose to save despite possible duplicates: every retry says so, as the first did. */
  readonly confirmed: boolean;
  /**
   * A save got no answer, or a server error that a proxy may give after the server saved, so it
   * may have gone through: a retry goes straight to the server, whose
   * answer is then the client already made, rather than to the duplicate check, which would find
   * that client and warn about it.
   */
  readonly uncertain: boolean;
}

function newAttempt(fields: Fields): Attempt {
  return { fields, key: crypto.randomUUID(), confirmed: false, uncertain: false };
}

type Outcome =
  | { readonly kind: 'saved'; readonly client: Client }
  | { readonly kind: 'duplicates'; readonly found: FoundDuplicates };

type Failure = 'unreachable' | 'failed' | 'conflict' | 'archived';

function failureOf(error: unknown): Failure {
  if (error instanceof ServerUnreachableError) return 'unreachable';
  if (isRefusal(error, 'CONFLICT')) return 'conflict';
  if (isRefusal(error, 'CLIENT_ARCHIVED')) return 'archived';
  return 'failed';
}

/**
 * The form that creates a client, or edits CLIENT (docs/modules/clients.md, Web). It asks the
 * duplicate check before saving, and shows success only once the server has saved: a failure
 * keeps what was typed (spec §15 case 11).
 */
export function ClientForm({
  client,
  onSaved,
  onCancel,
  onReload,
}: {
  /** The client to edit, as the form starts from it; none to create one. */
  readonly client?: Client;
  readonly onSaved: (client: Client) => void;
  readonly onCancel: () => void;
  /**
   * Reads the client again and starts the form over from it, after someone else changed it:
   * false when it couldn't be read, and the form stays as it is.
   */
  readonly onReload?: () => Promise<boolean>;
}) {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  const canCheck = session.permissions.includes('clients.read');
  // What the form started from, and the version it saves against: a client read again
  // meanwhile never moves them, so that someone else's change answers CONFLICT.
  const [base] = useState(client);
  const [initial] = useState(() => (base === undefined ? EMPTY : valuesOf(base)));
  const [values, setValues] = useState(initial);
  const [checked, setChecked] = useState(false);
  const [found, setFound] = useState<FoundDuplicates | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [reloading, setReloading] = useState<'no' | 'yes' | 'failed'>('no');
  const attempt = useRef<Attempt | null>(null);
  const [form, focusFirstInvalid] = useFirstInvalidFocus();
  const text = ru.app.clients.form;

  const change = (patch: Partial<Values>) => setValues((previous) => ({ ...previous, ...patch }));

  /** What the duplicate check is asked: an edit asks only about the name or phone it changed. */
  const duplicateRequest = (fields: Fields): ClientDuplicatesRequest | null => {
    if (base === undefined) {
      return { name: fields.name, ...(fields.phone !== null && { phone: fields.phone }) };
    }
    const before = fieldsOf(initial);
    const nameChanged = nameKey(fields.name) !== nameKey(before.name);
    const phoneChanged =
      fields.phone !== null && phoneKey(fields.phone) !== phoneKey(before.phone ?? '');
    if (!nameChanged && !phoneChanged) return null;
    return {
      ...(nameChanged && { name: fields.name }),
      ...(phoneChanged && fields.phone !== null && { phone: fields.phone }),
      exceptClientId: base.id,
    };
  };

  /** The matches to show after the save's own check found one: null when they can't be listed. */
  const listAgain = async (request: ClientDuplicatesRequest | null): Promise<FoundDuplicates> => {
    if (!canCheck || request === null) return { matches: null };
    try {
      const matches = await findClientDuplicates(request);
      return { matches: matches.length > 0 ? matches : null };
    } catch {
      return { matches: null };
    }
  };

  const save = async ({ fields, key, confirmed, uncertain }: Attempt): Promise<Client> => {
    const confirmation = confirmed ? { confirmDuplicate: true } : {};
    if (base === undefined) return createClient({ ...fields, ...confirmation }, key);
    const changes = changesOf(fieldsOf(initial), fields);
    const changed = Object.keys(changes).length > 0;
    try {
      // Sent even with no change, as the version alone: only the server can say that the client
      // is still as the form read it, not changed or archived since (spec §15 case 11).
      return await updateClient(base.id, { version: base.version, ...changes, ...confirmation });
    } catch (error) {
      // A retry after a lost answer: if the first try saved, the version moved on, and the client
      // as it is now holds the change, the user's own rather than someone else's. An edit with no
      // change saves nothing, so its CONFLICT is never its own doing.
      if (uncertain && changed && isRefusal(error, 'CONFLICT')) {
        const now = await queryClient.fetchQuery({ ...clientQuery(base.id), staleTime: 0 });
        if (holds(now, changes)) return now;
      }
      throw error;
    }
  };

  const saving = useMutation({
    mutationFn: async (confirm: boolean): Promise<Outcome> => {
      const fields = fieldsOf(values);
      const previous = attempt.current;
      let current =
        previous !== null && sameFields(previous.fields, fields) ? previous : newAttempt(fields);
      if (confirm) current = { ...current, confirmed: true };
      attempt.current = current;
      const request = duplicateRequest(fields);
      if (!current.confirmed && !current.uncertain && canCheck && request !== null) {
        const matches = await findClientDuplicates(request);
        if (matches.length > 0) return { kind: 'duplicates', found: { matches } };
      }
      try {
        return { kind: 'saved', client: await save(current) };
      } catch (error) {
        // The inputs can't change while it saves, so this is still the attempt of the input.
        if (isTransient(error)) attempt.current = { ...current, uncertain: true };
        // The save's own check: a match made meanwhile, or one the check route couldn't show.
        if (isRefusal(error, 'POSSIBLE_DUPLICATE')) {
          return { kind: 'duplicates', found: await listAgain(request) };
        }
        throw error;
      }
    },
    onMutate: () => {
      setFailure(null);
      setReloading('no');
    },
    onSuccess: (outcome) => {
      if (outcome.kind === 'duplicates') {
        setFound(outcome.found);
        return;
      }
      setFound(null);
      onSaved(outcome.client);
    },
    onError: (error) => {
      setFound(null);
      setFailure(failureOf(error));
    },
  });

  const problems = checked ? problemsOf(values) : {};
  // The input stays as it was sent until the server answers.
  const busy = saving.isPending;

  const reload = (reloadClient: () => Promise<boolean>) => {
    setReloading('yes');
    void reloadClient().then((reloaded) => {
      // Read again, the form starts over; else it stays as it is, with what was typed.
      if (!reloaded) setReloading('failed');
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (Object.keys(problemsOf(values)).length > 0) {
      focusFirstInvalid();
      return;
    }
    saving.mutate(false);
  };

  return (
    <>
      <form ref={form} noValidate onSubmit={submit} className="max-w-xl space-y-4">
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{text.type}</legend>
          <div className="flex flex-wrap gap-x-6">
            {CLIENT_TYPES.map((type) => (
              <label key={type} className="flex h-11 items-center gap-2">
                <Radio
                  name="client-type"
                  value={type}
                  checked={values.type === type}
                  disabled={busy}
                  onChange={() => change({ type })}
                />
                {ru.app.clients.types[type]}
              </label>
            ))}
          </div>
        </fieldset>
        <Field
          label={values.type === 'organization' ? text.organizationName : text.name}
          error={problems.name}
        >
          {(control) => (
            <Input
              {...control}
              value={values.name}
              maxLength={CLIENT_NAME_MAX_LENGTH}
              aria-required="true"
              readOnly={busy}
              autoComplete="off"
              onChange={(event) => change({ name: event.target.value })}
            />
          )}
        </Field>
        <Field label={text.phone}>
          {(control) => (
            <Input
              {...control}
              type="tel"
              value={values.phone}
              maxLength={CLIENT_PHONE_MAX_LENGTH}
              readOnly={busy}
              autoComplete="off"
              onChange={(event) => change({ phone: event.target.value })}
            />
          )}
        </Field>
        <Field label={text.contacts} hint={text.contactsHint}>
          {(control) => (
            <Textarea
              {...control}
              value={values.contacts}
              maxLength={CLIENT_TEXT_MAX_LENGTH}
              readOnly={busy}
              onChange={(event) => change({ contacts: event.target.value })}
            />
          )}
        </Field>
        <Field label={text.email} error={problems.email}>
          {(control) => (
            <Input
              {...control}
              // Not type="email", which turns a Cyrillic domain into Punycode.
              inputMode="email"
              value={values.email}
              maxLength={CLIENT_EMAIL_MAX_LENGTH}
              readOnly={busy}
              autoComplete="off"
              onChange={(event) => change({ email: event.target.value })}
            />
          )}
        </Field>
        <Field label={text.address}>
          {(control) => (
            <Textarea
              {...control}
              value={values.address}
              maxLength={CLIENT_TEXT_MAX_LENGTH}
              readOnly={busy}
              onChange={(event) => change({ address: event.target.value })}
            />
          )}
        </Field>
        <Field label={text.notes}>
          {(control) => (
            <Textarea
              {...control}
              value={values.notes}
              maxLength={CLIENT_TEXT_MAX_LENGTH}
              readOnly={busy}
              onChange={(event) => change({ notes: event.target.value })}
            />
          )}
        </Field>
        {failure === 'conflict' ? (
          <Alert variant="destructive" className="space-y-3">
            <p>{text.conflict}</p>
            {reloading === 'failed' && <p>{ru.app.clients.card.loadFailed}</p>}
            {onReload !== undefined && (
              <Button
                variant="outline"
                disabled={reloading === 'yes'}
                onClick={() => reload(onReload)}
              >
                {text.reload}
              </Button>
            )}
          </Alert>
        ) : (
          failure !== null && (
            <Alert variant="destructive">
              {failure === 'unreachable'
                ? text.unreachable
                : failure === 'archived'
                  ? text.archived
                  : text.failed}
            </Alert>
          )
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>
            {busy ? text.saving : text.save}
          </Button>
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            {text.cancel}
          </Button>
        </div>
      </form>
      <DuplicatesDialog
        found={found}
        saving={busy}
        onSaveAnyway={() => saving.mutate(true)}
        onBack={() => setFound(null)}
      />
    </>
  );
}
