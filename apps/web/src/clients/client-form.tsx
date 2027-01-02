import {
  CLIENT_EMAIL_MAX_LENGTH,
  CLIENT_NAME_MAX_LENGTH,
  CLIENT_PHONE_MAX_LENGTH,
  CLIENT_TEXT_MAX_LENGTH,
  CLIENT_TYPES,
  type Client,
  type ClientDuplicatesRequest,
} from '@motoservice/contracts';
import { nameKey, phoneKey } from '@motoservice/domain';
import { ru } from '@motoservice/i18n';
import { Alert, Button, Field, Input, Radio, Textarea } from '@motoservice/ui';
import { useMutation } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { isRefusal, ServerUnreachableError } from '../api/client.ts';
import { createClient, findClientDuplicates, updateClient } from '../api/clients.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { DuplicatesDialog, type FoundDuplicates } from './duplicates-dialog.tsx';

type ClientType = (typeof CLIENT_TYPES)[number];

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

/** The fields as the server takes them: trimmed where it trims, and blank as null. */
function fieldsOf(values: Values) {
  return {
    type: values.type,
    name: values.name.trim(),
    phone: blankAsNull(values.phone.trim()),
    contacts: blankAsNull(values.contacts),
    email: blankAsNull(values.email.trim()),
    address: blankAsNull(values.address),
    notes: blankAsNull(values.notes),
  };
}

type Fields = ReturnType<typeof fieldsOf>;

/** The fields AFTER changes from BEFORE: an edit sends only those. */
function changesOf(before: Fields, after: Fields): Partial<Fields> {
  const changes: Partial<Record<keyof Fields, unknown>> = {};
  for (const name of Object.keys(after) as (keyof Fields)[]) {
    if (after[name] !== before[name]) changes[name] = after[name];
  }
  return changes as Partial<Fields>;
}

/** As the server checks an email: something, an @, and something, with no spaces. */
const EMAIL = /^[^\s@]+@[^\s@]+$/;

function problemsOf(values: Values): { readonly name?: string; readonly email?: string } {
  const email = values.email.trim();
  return {
    ...(values.name.trim() === '' && { name: ru.app.form.required }),
    ...(email !== '' && !EMAIL.test(email) && { email: ru.app.clients.form.emailInvalid }),
  };
}

/**
 * One try at saving the input as it stands. Its Idempotency-Key lets the server answer a retry
 * after a lost answer with the client the first try made, so it lasts until the input changes
 * (docs/modules/clients.md, Retries).
 */
interface Attempt {
  readonly key: string;
  /** The user chose to save despite possible duplicates: every retry says so, as the first did. */
  readonly confirmed: boolean;
  /**
   * A save got no answer, and may have gone through: a retry goes straight to the server, whose
   * answer is then the client already made, rather than to the duplicate check, which would find
   * that client and warn about it.
   */
  readonly uncertain: boolean;
}

function newAttempt(): Attempt {
  return { key: crypto.randomUUID(), confirmed: false, uncertain: false };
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
  /** Reads the client again and starts over from it, after someone else changed it. */
  readonly onReload?: () => void;
}) {
  const { session } = useSignedIn();
  const canCheck = session.permissions.includes('clients.read');
  // What the form started from, and the version it saves against: a client read again
  // meanwhile never moves them, so that someone else's change answers CONFLICT.
  const [base] = useState(client);
  const [initial] = useState(() => (base === undefined ? EMPTY : valuesOf(base)));
  const [values, setValues] = useState(initial);
  const [checked, setChecked] = useState(false);
  const [found, setFound] = useState<FoundDuplicates | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [firstAttempt] = useState(newAttempt);
  const attempt = useRef(firstAttempt);
  const text = ru.app.clients.form;

  const change = (patch: Partial<Values>) => {
    setValues((previous) => ({ ...previous, ...patch }));
    // Other input is another request, which the server must not take for the last one.
    attempt.current = newAttempt();
  };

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

  const save = (fields: Fields, confirmed: boolean): Promise<Client> => {
    const confirmation = confirmed ? { confirmDuplicate: true } : {};
    if (base === undefined) {
      return createClient({ ...fields, ...confirmation }, attempt.current.key);
    }
    const changes = changesOf(fieldsOf(initial), fields);
    if (Object.keys(changes).length === 0) return Promise.resolve(base);
    return updateClient(base.id, { version: base.version, ...changes, ...confirmation });
  };

  const saving = useMutation({
    mutationFn: async (confirm: boolean): Promise<Outcome> => {
      if (confirm) attempt.current = { ...attempt.current, confirmed: true };
      const { confirmed, uncertain } = attempt.current;
      const fields = fieldsOf(values);
      const request = duplicateRequest(fields);
      if (!confirmed && !uncertain && canCheck && request !== null) {
        const matches = await findClientDuplicates(request);
        if (matches.length > 0) return { kind: 'duplicates', found: { matches } };
      }
      try {
        return { kind: 'saved', client: await save(fields, confirmed) };
      } catch (error) {
        if (error instanceof ServerUnreachableError) {
          attempt.current = { ...attempt.current, uncertain: true };
        }
        // The save's own check: a match made meanwhile, or one the check route couldn't show.
        if (isRefusal(error, 'POSSIBLE_DUPLICATE')) {
          return { kind: 'duplicates', found: await listAgain(request) };
        }
        throw error;
      }
    },
    onMutate: () => setFailure(null),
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

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (Object.keys(problemsOf(values)).length > 0) return;
    saving.mutate(false);
  };

  return (
    <>
      <form noValidate onSubmit={submit} className="max-w-xl space-y-4">
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{text.type}</legend>
          <div className="flex flex-wrap gap-x-6">
            {CLIENT_TYPES.map((type) => (
              <label key={type} className="flex h-11 items-center gap-2">
                <Radio
                  name="client-type"
                  value={type}
                  checked={values.type === type}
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
              onChange={(event) => change({ contacts: event.target.value })}
            />
          )}
        </Field>
        <Field label={text.email} error={problems.email}>
          {(control) => (
            <Input
              {...control}
              type="email"
              value={values.email}
              maxLength={CLIENT_EMAIL_MAX_LENGTH}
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
              onChange={(event) => change({ notes: event.target.value })}
            />
          )}
        </Field>
        {failure === 'conflict' ? (
          <Alert variant="destructive" className="space-y-3">
            <p>{text.conflict}</p>
            {onReload !== undefined && (
              <Button variant="outline" onClick={onReload}>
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
          <Button type="submit" disabled={saving.isPending}>
            {saving.isPending ? text.saving : text.save}
          </Button>
          <Button variant="outline" disabled={saving.isPending} onClick={onCancel}>
            {text.cancel}
          </Button>
        </div>
      </form>
      <DuplicatesDialog
        found={found}
        saving={saving.isPending}
        onSaveAnyway={() => saving.mutate(true)}
        onBack={() => setFound(null)}
      />
    </>
  );
}
