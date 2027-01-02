import type { Service, UpdateServiceRequest } from '@motoservice/contracts';
import {
  isServiceUnit,
  money,
  nameKey,
  SERVICE_CATEGORY_MAX_LENGTH,
  SERVICE_DESCRIPTION_MAX_LENGTH,
  SERVICE_NAME_MAX_LENGTH,
  SERVICE_PRICE_MAX,
  SERVICE_UNITS,
  singleLine,
  type ServiceUnit,
} from '@motoservice/domain';
import { fill, formatMoney, ru } from '@motoservice/i18n';
import { Alert, Button, Field, Input, Select, Textarea } from '@motoservice/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { isRefusal, isTransient, ServerUnreachableError } from '../api/client.ts';
import {
  createService,
  serviceCategoriesQuery,
  serviceQuery,
  updateService,
} from '../api/services.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { priceInput, readPrice, type PriceReading } from './price.ts';
import { priceText, unitName, workshopCurrency } from './service-text.ts';

/** The unit a new service starts with: the job as a whole (docs/modules/services.md, Rules). */
const FIRST_UNIT: ServiceUnit = 'service';

/**
 * How long a price may be typed: room for the highest, with its digit groups and kopecks, and
 * more, so that a price too high is told as such rather than cut short.
 */
const PRICE_MAX_LENGTH = 20;

/** What the form's fields hold, as typed. */
interface Values {
  readonly name: string;
  readonly category: string;
  readonly price: string;
  /** A unit's code. One this client doesn't know stays as it is, unless the user picks another. */
  readonly unit: string;
  readonly description: string;
}

const EMPTY: Values = { name: '', category: '', price: '', unit: FIRST_UNIT, description: '' };

function valuesOf(service: Service): Values {
  return {
    name: service.name,
    category: service.category ?? '',
    price: priceInput(service.price),
    unit: service.unit,
    description: service.description ?? '',
  };
}

/** A one-line field as the server keeps it: without what shows as nothing, or null when blank. */
function lineOrNull(text: string): string | null {
  const line = singleLine(text);
  return line === '' ? null : line;
}

/**
 * The fields as the server keeps them, with PRICE for the price typed: the one-line ones cleaned as
 * it cleans them, the description as typed, and blank as null.
 */
function fieldsOf(values: Values, price: number) {
  return {
    name: singleLine(values.name),
    category: lineOrNull(values.category),
    description: singleLine(values.description) === '' ? null : values.description,
    price,
    unit: values.unit,
  };
}

type Fields = ReturnType<typeof fieldsOf>;

const FIELD_NAMES = Object.keys(fieldsOf(EMPTY, 0)) as (keyof Fields)[];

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

/** A category as the server keys it, for uniqueness and the filter: '' when there is none. */
function categoryKey(category: string | null): string {
  return category === null ? '' : nameKey(category);
}

/**
 * Whether SERVICE, as the server has it, holds CHANGES. Its category counts by its key: a category
 * takes the spelling the other services of it share (docs/modules/services.md, Categories).
 */
function holds(service: Service, changes: Partial<Fields>): boolean {
  const now = fieldsOf(valuesOf(service), service.price);
  return FIELD_NAMES.every((name) => {
    if (!(name in changes)) return true;
    if (name === 'category') {
      return categoryKey(changes.category ?? null) === categoryKey(now.category);
    }
    return changes[name] === now[name];
  });
}

/** A unit the server takes: the form offers no other, beside the one the service has already. */
function knownUnit(unit: string): ServiceUnit {
  if (!isServiceUnit(unit)) throw new Error(`Not a unit this client knows: ${unit}`);
  return unit;
}

/** The edit that sends CHANGES, as of VERSION. */
function updateRequest(version: number, changes: Partial<Fields>): UpdateServiceRequest {
  const { unit, ...rest } = changes;
  return { version, ...rest, ...(unit !== undefined && { unit: knownUnit(unit) }) };
}

/** What the form says of a price as READING found it, in CURRENCY; nothing for a price. */
function priceProblem(reading: PriceReading, currency: string): string | undefined {
  const text = ru.app.services.form;
  switch (reading.kind) {
    case 'price':
      return undefined;
    case 'blank':
      return ru.app.form.required;
    case 'invalid':
      return text.priceInvalid;
    case 'negative':
      return text.priceNegative;
    case 'too_high':
      return fill(text.priceTooHigh, { max: formatMoney(money(SERVICE_PRICE_MAX), currency) });
  }
}

interface Problems {
  readonly name?: string;
  readonly price?: string;
}

/** What keeps VALUES from being saved: the name and the price are required, and a price has bounds. */
function problemsOf(values: Values, currency: string): Problems {
  const price = priceProblem(readPrice(values.price), currency);
  return {
    ...(singleLine(values.name) === '' && { name: ru.app.form.required }),
    ...(price !== undefined && { price }),
  };
}

/** The name and category, as keys, that the server said an active service has already. */
interface Taken {
  readonly name: string;
  readonly category: string;
}

function takenOf(fields: Pick<Fields, 'name' | 'category'>): Taken {
  return { name: nameKey(fields.name), category: categoryKey(fields.category) };
}

/**
 * One try at saving FIELDS. Its Idempotency-Key lets the server answer a retry after a lost answer
 * with the service the first try made, so it goes with these fields and no others: other input is
 * another request, and the same input again, even typed anew, is a retry of it
 * (docs/modules/services.md, Retries).
 */
interface Attempt {
  readonly fields: Fields;
  readonly key: string;
  /**
   * A save got no answer, or a server error that a proxy may give after the server saved, so it
   * may have gone through: an edit's retry that then meets CONFLICT takes the service, read again,
   * for its own save, if it holds the change.
   */
  readonly uncertain: boolean;
}

function newAttempt(fields: Fields): Attempt {
  return { fields, key: crypto.randomUUID(), uncertain: false };
}

type Failure = 'unreachable' | 'failed' | 'conflict' | 'archived' | 'forbidden';

function failureOf(error: unknown): Failure {
  if (error instanceof ServerUnreachableError) return 'unreachable';
  if (isRefusal(error, 'CONFLICT')) return 'conflict';
  if (isRefusal(error, 'SERVICE_ARCHIVED')) return 'archived';
  if (isRefusal(error, 'FORBIDDEN')) return 'forbidden';
  return 'failed';
}

/**
 * The form that creates a service, or edits SERVICE (docs/modules/services.md, Web). It shows
 * success only once the server has saved: a failure keeps what was typed (spec §15 case 11).
 */
export function ServiceForm({
  service,
  justSaved = false,
  onSaved,
  onCancel,
  onReload,
}: {
  /** The service to edit, as the form starts from it; none to create one. */
  readonly service?: Service;
  /** The form starts over from a save of its own: it says so, until something is typed. */
  readonly justSaved?: boolean;
  readonly onSaved: (service: Service) => void;
  readonly onCancel: () => void;
  /**
   * Reads the service again and starts the form over from it, after someone else changed or
   * archived it: false when it couldn't be read, and the form stays as it is.
   */
  readonly onReload?: () => Promise<boolean>;
}) {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  const currency = workshopCurrency(session);
  // What the form started from, and the version it saves against: a service read again
  // meanwhile never moves them, so that someone else's change answers CONFLICT.
  const [base] = useState(service);
  const [initial] = useState(() => (base === undefined ? EMPTY : valuesOf(base)));
  const [values, setValues] = useState(initial);
  const [checked, setChecked] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [taken, setTaken] = useState<Taken | null>(null);
  const [saved, setSaved] = useState(justSaved);
  const [reloading, setReloading] = useState<'no' | 'yes' | 'failed'>('no');
  const attempt = useRef<Attempt | null>(null);
  // The categories in use, to suggest; the field takes any other all the same.
  const categories = useQuery(serviceCategoriesQuery());
  const suggestions = useId();
  const text = ru.app.services.form;

  const change = (patch: Partial<Values>) => {
    setSaved(false);
    setValues((previous) => ({ ...previous, ...patch }));
  };

  const save = async ({ fields, key, uncertain }: Attempt): Promise<Service> => {
    if (base === undefined) return createService({ ...fields, unit: knownUnit(fields.unit) }, key);
    const changes = changesOf(fieldsOf(initial, base.price), fields);
    if (Object.keys(changes).length === 0) return base;
    try {
      return await updateService(base.id, updateRequest(base.version, changes));
    } catch (error) {
      // A retry after a lost answer: if the first try saved, the version moved on, and the service
      // as it is now holds the change, the user's own rather than someone else's.
      if (uncertain && isRefusal(error, 'CONFLICT')) {
        const now = await queryClient.fetchQuery({ ...serviceQuery(base.id), staleTime: 0 });
        if (holds(now, changes)) return now;
      }
      throw error;
    }
  };

  const saving = useMutation({
    mutationFn: async (fields: Fields): Promise<Service> => {
      const previous = attempt.current;
      const current =
        previous !== null && sameFields(previous.fields, fields) ? previous : newAttempt(fields);
      attempt.current = current;
      try {
        return await save(current);
      } catch (error) {
        // The inputs can't change while it saves, so this is still the attempt of the input.
        if (isTransient(error)) attempt.current = { ...current, uncertain: true };
        throw error;
      }
    },
    onMutate: () => {
      setFailure(null);
      setTaken(null);
      setReloading('no');
    },
    onSuccess: (savedService) => onSaved(savedService),
    onError: (error, fields) => {
      if (isRefusal(error, 'SERVICE_NAME_TAKEN')) {
        setTaken(takenOf(fields));
        return;
      }
      setFailure(failureOf(error));
    },
  });

  const problems = checked ? problemsOf(values, currency) : {};
  // The input stays as it was sent until the server answers.
  const busy = saving.isPending;
  // The clash the server found, while the name and category are still the ones it found it for.
  const clash =
    taken !== null &&
    taken.name === nameKey(singleLine(values.name)) &&
    taken.category === categoryKey(lineOrNull(values.category));

  const reload = (reloadService: () => Promise<boolean>) => {
    setReloading('yes');
    void reloadService().then((reloaded) => {
      // Read again, the form starts over; else it stays as it is, with what was typed.
      if (!reloaded) setReloading('failed');
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    const price = readPrice(values.price);
    if (Object.keys(problemsOf(values, currency)).length > 0 || price.kind !== 'price') return;
    setSaved(false);
    saving.mutate(fieldsOf(values, price.price));
  };

  const failureText = (shown: Failure): string => {
    switch (shown) {
      case 'unreachable':
        return text.unreachable;
      case 'forbidden':
        return base === undefined ? text.noCreatePermission : text.noEditPermission;
      default:
        return text.failed;
    }
  };

  return (
    <form noValidate onSubmit={submit} className="max-w-xl space-y-4">
      <Field label={text.name} error={problems.name ?? (clash ? text.nameTaken : undefined)}>
        {(control) => (
          <Input
            {...control}
            value={values.name}
            maxLength={SERVICE_NAME_MAX_LENGTH}
            aria-required="true"
            readOnly={busy}
            autoComplete="off"
            onChange={(event) => change({ name: event.target.value })}
          />
        )}
      </Field>
      <Field label={text.category} hint={text.categoryHint}>
        {(control) => (
          <>
            <Input
              {...control}
              list={suggestions}
              value={values.category}
              maxLength={SERVICE_CATEGORY_MAX_LENGTH}
              readOnly={busy}
              autoComplete="off"
              onChange={(event) => change({ category: event.target.value })}
            />
            <datalist id={suggestions}>
              {categories.data?.map((category) => (
                <option key={category} value={category} />
              ))}
            </datalist>
          </>
        )}
      </Field>
      <Field label={text.price} hint={text.priceHint} error={problems.price}>
        {(control) => (
          <Input
            {...control}
            inputMode="decimal"
            value={values.price}
            maxLength={PRICE_MAX_LENGTH}
            aria-required="true"
            readOnly={busy}
            autoComplete="off"
            onChange={(event) => change({ price: event.target.value })}
          />
        )}
      </Field>
      <Field label={text.unit}>
        {(control) => (
          <Select
            {...control}
            value={values.unit}
            disabled={busy}
            onChange={(event) => change({ unit: event.target.value })}
          >
            {SERVICE_UNITS.map((unit) => (
              <option key={unit} value={unit}>
                {unitName(unit)}
              </option>
            ))}
            {/* A unit from a newer server stays a choice, so that a save leaves it as it is. */}
            {!isServiceUnit(initial.unit) && (
              <option value={initial.unit}>{unitName(initial.unit)}</option>
            )}
          </Select>
        )}
      </Field>
      <Field label={text.description}>
        {(control) => (
          <Textarea
            {...control}
            value={values.description}
            maxLength={SERVICE_DESCRIPTION_MAX_LENGTH}
            readOnly={busy}
            onChange={(event) => change({ description: event.target.value })}
          />
        )}
      </Field>
      {failure === 'conflict' || failure === 'archived' ? (
        <Alert variant="destructive" className="space-y-3">
          <p>{failure === 'conflict' ? text.conflict : text.archived}</p>
          {reloading === 'failed' && <p>{ru.app.services.card.loadFailed}</p>}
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
        failure !== null && <Alert variant="destructive">{failureText(failure)}</Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? text.saving : text.save}
        </Button>
        <Button variant="outline" disabled={busy} onClick={onCancel}>
          {text.cancel}
        </Button>
        {/* Always there, so that screen readers announce the save as it is confirmed. */}
        <p role="status" className="flex items-center gap-2 px-2 text-sm">
          {saved && (
            <>
              <Check aria-hidden="true" className="size-4 shrink-0" />
              {text.saved}
            </>
          )}
        </p>
      </div>
    </form>
  );
}

/**
 * The fields of SERVICE, read-only, for a user who may not edit it, or while it is archived
 * (docs/modules/services.md, Web).
 */
export function ServiceDetails({
  service,
  currency,
}: {
  readonly service: Service;
  readonly currency: string;
}) {
  const text = ru.app.services.form;
  return (
    <div className="max-w-xl space-y-4">
      <Field label={text.name}>
        {(control) => <Input {...control} value={service.name} readOnly />}
      </Field>
      <Field label={text.category}>
        {(control) => <Input {...control} value={service.category ?? ''} readOnly />}
      </Field>
      <Field label={text.price}>
        {(control) => <Input {...control} value={priceText(service.price, currency)} readOnly />}
      </Field>
      <Field label={text.unit}>
        {(control) => <Input {...control} value={unitName(service.unit)} readOnly />}
      </Field>
      <Field label={text.description}>
        {(control) => <Textarea {...control} value={service.description ?? ''} readOnly />}
      </Field>
    </div>
  );
}
