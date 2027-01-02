import type { AddReadingRequest, Vehicle, VehicleReading } from '@motoservice/contracts';
import {
  ENGINE_HOURS_UNIT,
  READING_REASON_MAX_LENGTH,
  READING_TYPES,
  readingNeighbours,
  readingPlace,
  singleLine,
  VEHICLE_YEAR_MIN,
  wallClock,
  type ReadingType,
} from '@motoservice/domain';
import { fill, formatCalendarDate, formatReading, ru } from '@motoservice/i18n';
import { Alert, Button, Dialog, Field, Input, Radio, Textarea } from '@motoservice/ui';
import { useMutation } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { isRefusal, ServerUnreachableError } from '../api/client.ts';
import { addReading } from '../api/vehicles.ts';
import { useFirstInvalidFocus } from '../forms/use-first-invalid-focus.ts';
import { parseReadingValue } from './reading-value.ts';
import { readingTypeName, unitName } from './vehicle-text.ts';

/**
 * How the dialog ended: the reading the server saved, or the user changed their mind, whether or
 * not a try was sent first. A try whose answer was lost may have added the reading all the same.
 */
export type ReadingOutcome =
  | { readonly kind: 'saved'; readonly reading: VehicleReading }
  | { readonly kind: 'cancelled'; readonly tried: boolean };

/**
 * Adding a reading (docs/modules/vehicles.md, The reading dialog): a mileage or engine-hours
 * reading, dated today in the workshop's time zone unless the user says otherwise. A reading out of
 * order in its history asks for a reason, which needs readings.lower.
 */
export function ReadingDialog({
  open,
  vehicle,
  history,
  timeZone,
  canLower,
  onStale,
  onClose,
}: {
  readonly open: boolean;
  readonly vehicle: Vehicle;
  /** The vehicle's readings, newest first; undefined until they load. */
  readonly history: readonly VehicleReading[] | undefined;
  readonly timeZone: string;
  readonly canLower: boolean;
  /** Reads the vehicle and its history again: the server holds another than the card shows. */
  readonly onStale: () => void;
  readonly onClose: (outcome: ReadingOutcome) => void;
}) {
  return (
    <Dialog open={open} label={ru.app.vehicles.readingDialog.heading}>
      {open && (
        <ReadingForm
          vehicle={vehicle}
          history={history}
          timeZone={timeZone}
          canLower={canLower}
          onStale={onStale}
          onClose={onClose}
        />
      )}
    </Dialog>
  );
}

/** What the dialog's fields hold, as typed. */
interface Values {
  readonly type: ReadingType;
  readonly value: string;
  /** YYYY-MM-DD, as a date field gives it. */
  readonly takenOn: string;
  readonly reason: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The earliest date the server takes for a reading: the first day of the earliest model year. */
const EARLIEST_DATE = `${VEHICLE_YEAR_MIN}-01-01`;

/**
 * What a save sends: the input alone, never what the history shown makes of it, which a refetch
 * may change between a try and its retry. A reason goes whenever one is typed: the server keeps it
 * only for a reading out of order, and finds one with nothing to see in it blank, as this does.
 */
function bodyOf(values: Values, value: number): AddReadingRequest {
  return {
    type: values.type,
    value,
    takenOn: values.takenOn,
    ...(singleLine(values.reason) !== '' && { reason: values.reason.trim() }),
  };
}

function sameBody(one: AddReadingRequest, other: AddReadingRequest): boolean {
  return (
    one.type === other.type &&
    one.value === other.value &&
    one.takenOn === other.takenOn &&
    one.reason === other.reason
  );
}

/**
 * One try at adding BODY. Its Idempotency-Key lets the server answer a retry after a lost answer
 * with the reading the first try added, so it goes with this body and no other: other input is
 * another request, and the same input again, even typed anew, is a retry of it.
 */
interface Attempt {
  readonly body: AddReadingRequest;
  readonly key: string;
}

type Failure = 'unreachable' | 'failed' | 'forbidden' | 'archived' | 'future';

function failureOf(error: unknown): Failure {
  if (error instanceof ServerUnreachableError) return 'unreachable';
  if (isRefusal(error, 'FORBIDDEN')) return 'forbidden';
  if (isRefusal(error, 'VEHICLE_ARCHIVED')) return 'archived';
  if (isRefusal(error, 'READING_DATE_IN_FUTURE')) return 'future';
  return 'failed';
}

function ReadingForm({
  vehicle,
  history,
  timeZone,
  canLower,
  onStale,
  onClose,
}: {
  readonly vehicle: Vehicle;
  readonly history: readonly VehicleReading[] | undefined;
  readonly timeZone: string;
  readonly canLower: boolean;
  readonly onStale: () => void;
  readonly onClose: (outcome: ReadingOutcome) => void;
}) {
  const [today] = useState(() => wallClock(Date.now(), timeZone).date);
  const [values, setValues] = useState<Values>({
    type: 'mileage',
    value: '',
    takenOn: today,
    reason: '',
  });
  const [checked, setChecked] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  // The server wants a reason the history shown here didn't call for: it holds more readings.
  const [reasonDemanded, setReasonDemanded] = useState(false);
  const attempt = useRef<Attempt | null>(null);
  const [form, focusFirstInvalid] = useFirstInvalidFocus();
  const text = ru.app.vehicles.readingDialog;

  const change = (patch: Partial<Values>) => {
    setValues((previous) => ({ ...previous, ...patch }));
    if (patch.type !== undefined || patch.value !== undefined || patch.takenOn !== undefined) {
      setReasonDemanded(false);
    }
    // The server's word stands only for what it was sent: the date in the future for that date,
    // the missing permission and the archived vehicle for that input.
    setFailure((shown) =>
      shown === 'forbidden' ||
      shown === 'archived' ||
      (shown === 'future' && patch.takenOn !== undefined)
        ? null
        : shown,
    );
  };

  // Mileage is in the vehicle's unit now, and compared within it (docs/modules/vehicles.md,
  // Mileage unit); engine hours in hours.
  const unit = values.type === 'mileage' ? vehicle.mileageUnit : ENGINE_HOURS_UNIT;
  const parsed = parseReadingValue(values.value, values.type);
  const dateValid = DATE.test(values.takenOn);
  const dateInFuture = dateValid && values.takenOn > today;
  const dateTooEarly = dateValid && values.takenOn < EARLIEST_DATE;
  const neighbours = readingNeighbours(history ?? [], {
    type: values.type,
    unit,
    takenOn: values.takenOn,
  });
  const place =
    parsed.kind === 'value' && dateValid && !dateInFuture && !dateTooEarly
      ? readingPlace(parsed.value, neighbours)
      : 'in_order';
  const outOfOrder = place !== 'in_order' || reasonDemanded;

  const valueProblem =
    parsed.kind === 'empty'
      ? ru.app.form.required
      : parsed.kind === 'invalid'
        ? values.type === 'mileage'
          ? text.mileageInvalid
          : text.hoursInvalid
        : parsed.kind === 'too_large'
          ? text.tooLarge
          : undefined;
  const dateProblem = !dateValid
    ? ru.app.form.required
    : dateInFuture
      ? text.dateInFuture
      : dateTooEarly
        ? fill(text.dateTooEarly, { date: formatCalendarDate(EARLIEST_DATE) })
        : undefined;
  // The server's today may come sooner than the page's, as after midnight.
  const dateShown =
    (checked ? dateProblem : undefined) ?? (failure === 'future' ? text.dateInFuture : undefined);
  const reasonProblem =
    outOfOrder && canLower && singleLine(values.reason) === '' ? ru.app.form.required : undefined;

  const saving = useMutation({
    mutationFn: (body: AddReadingRequest) => {
      const previous = attempt.current;
      const current =
        previous !== null && sameBody(previous.body, body)
          ? previous
          : { body, key: crypto.randomUUID() };
      attempt.current = current;
      return addReading(vehicle.id, current.body, current.key);
    },
    onMutate: () => setFailure(null),
    onSuccess: (reading) => onClose({ kind: 'saved', reading }),
    onError: (error) => {
      if (isRefusal(error, 'REASON_REQUIRED')) {
        // The history changed meanwhile: read it again, and ask for the reason.
        setReasonDemanded(true);
        onStale();
        focusFirstInvalid();
        return;
      }
      const shown = failureOf(error);
      // The server holds another history, or vehicle, than the card shows. A key it took for
      // another reading, which keys tied to their input rule out, gets the history read again too,
      // and never a new key: that could add the reading twice.
      if (
        shown === 'forbidden' ||
        shown === 'archived' ||
        isRefusal(error, 'IDEMPOTENCY_KEY_REUSED')
      ) {
        onStale();
      }
      setFailure(shown);
      // The server's today came sooner than the page's: the date says so.
      if (shown === 'future') focusFirstInvalid();
    },
  });
  // The input stays as it was sent until the server answers.
  const busy = saving.isPending;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (
      parsed.kind !== 'value' ||
      dateProblem !== undefined ||
      reasonProblem !== undefined ||
      (outOfOrder && !canLower)
    ) {
      focusFirstInvalid();
      return;
    }
    saving.mutate(bodyOf(values, parsed.value));
  };

  // The reading out of order beside it, in the words of the spec's prompts.
  const neighbour = place === 'lower' ? neighbours.previous : neighbours.next;
  const placeText =
    place !== 'in_order' && neighbour !== null
      ? fill(place === 'lower' ? text.lower : text.higher, {
          reading: formatReading(neighbour.value, neighbour.unit),
          date: formatCalendarDate(neighbour.takenOn),
        })
      : text.outOfOrder;
  const showPlace = checked && outOfOrder;
  // Said once: beside the prompt, when it shows, or else as the server's answer.
  const forbiddenShown = showPlace && !canLower;

  return (
    <form ref={form} noValidate onSubmit={submit} className="space-y-4 p-6">
      <h2 className="text-lg font-semibold">{text.heading}</h2>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{text.type}</legend>
        <div className="flex flex-wrap gap-x-6">
          {READING_TYPES.map((type) => (
            <label key={type} className="flex h-11 items-center gap-2">
              <Radio
                name="reading-type"
                value={type}
                checked={values.type === type}
                disabled={busy}
                onChange={() => change({ type })}
              />
              {readingTypeName(type)}
            </label>
          ))}
        </div>
      </fieldset>
      <Field
        label={fill(text.value, { unit: unitName(unit) })}
        error={checked ? valueProblem : undefined}
      >
        {(control) => (
          <Input
            {...control}
            inputMode={values.type === 'mileage' ? 'numeric' : 'decimal'}
            value={values.value}
            readOnly={busy}
            autoComplete="off"
            onChange={(event) => change({ value: event.target.value })}
          />
        )}
      </Field>
      <Field label={text.date} error={dateShown}>
        {(control) => (
          <Input
            {...control}
            type="date"
            min={EARLIEST_DATE}
            max={today}
            value={values.takenOn}
            readOnly={busy}
            onChange={(event) => change({ takenOn: event.target.value })}
          />
        )}
      </Field>
      {showPlace && (
        <Alert className="space-y-1">
          <p>{placeText}</p>
          {forbiddenShown && <p className="text-destructive">{text.forbidden}</p>}
        </Alert>
      )}
      {showPlace && canLower && (
        <Field label={text.reason} error={reasonProblem}>
          {(control) => (
            <Textarea
              {...control}
              value={values.reason}
              maxLength={READING_REASON_MAX_LENGTH}
              readOnly={busy}
              onChange={(event) => change({ reason: event.target.value })}
            />
          )}
        </Field>
      )}
      {failure !== null && failure !== 'future' && !(failure === 'forbidden' && forbiddenShown) && (
        <Alert variant="destructive">
          {failure === 'unreachable'
            ? text.unreachable
            : failure === 'forbidden'
              ? text.forbidden
              : failure === 'archived'
                ? text.archived
                : text.failed}
        </Alert>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => onClose({ kind: 'cancelled', tried: attempt.current !== null })}
        >
          {text.cancel}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? text.saving : text.save}
        </Button>
      </div>
    </form>
  );
}
