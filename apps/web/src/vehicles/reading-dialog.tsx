import type { Vehicle, VehicleReading } from '@motoservice/contracts';
import {
  ENGINE_HOURS_UNIT,
  READING_REASON_MAX_LENGTH,
  READING_TYPES,
  readingNeighbours,
  readingPlace,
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
import { parseReadingValue } from './reading-value.ts';
import { readingTypeName, unitName } from './vehicle-text.ts';

/** How the dialog ended: the reading the server saved, or the user changed their mind. */
export type ReadingOutcome =
  { readonly kind: 'saved'; readonly reading: VehicleReading } | { readonly kind: 'cancelled' };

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
  // The Idempotency-Key of the input as it stands: a retry after a lost answer sends it again,
  // and gets the reading the first try made, never a second one.
  const [firstKey] = useState(() => crypto.randomUUID());
  const key = useRef(firstKey);
  const text = ru.app.vehicles.readingDialog;

  const change = (patch: Partial<Values>) => {
    setValues((previous) => ({ ...previous, ...patch }));
    if (patch.type !== undefined || patch.value !== undefined || patch.takenOn !== undefined) {
      setReasonDemanded(false);
    }
    // The server's word on the date stands only for the date it was given.
    if (patch.takenOn !== undefined) setFailure((shown) => (shown === 'future' ? null : shown));
    // Other input is another request, which the server must not take for the last one.
    key.current = crypto.randomUUID();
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
    outOfOrder && canLower && values.reason.trim() === '' ? ru.app.form.required : undefined;

  const saving = useMutation({
    mutationFn: (value: number) =>
      addReading(
        vehicle.id,
        {
          type: values.type,
          value,
          takenOn: values.takenOn,
          ...(outOfOrder && { reason: values.reason.trim() }),
        },
        key.current,
      ),
    onMutate: () => setFailure(null),
    onSuccess: (reading) => onClose({ kind: 'saved', reading }),
    onError: (error) => {
      if (isRefusal(error, 'REASON_REQUIRED')) {
        // The history changed meanwhile: read it again, and ask for the reason.
        setReasonDemanded(true);
        onStale();
        return;
      }
      if (isRefusal(error, 'IDEMPOTENCY_KEY_REUSED')) key.current = crypto.randomUUID();
      const shown = failureOf(error);
      // The server holds another history, or vehicle, than the card shows.
      if (shown === 'forbidden' || shown === 'archived') onStale();
      setFailure(shown);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    if (parsed.kind !== 'value' || dateProblem !== undefined || reasonProblem !== undefined) return;
    if (outOfOrder && !canLower) return;
    saving.mutate(parsed.value);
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

  return (
    <form noValidate onSubmit={submit} className="space-y-4 p-6">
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
            onChange={(event) => change({ takenOn: event.target.value })}
          />
        )}
      </Field>
      {showPlace && (
        <Alert className="space-y-1">
          <p>{placeText}</p>
          {!canLower && <p className="text-destructive">{text.forbidden}</p>}
        </Alert>
      )}
      {showPlace && canLower && (
        <Field label={text.reason} error={reasonProblem}>
          {(control) => (
            <Textarea
              {...control}
              value={values.reason}
              maxLength={READING_REASON_MAX_LENGTH}
              onChange={(event) => change({ reason: event.target.value })}
            />
          )}
        </Field>
      )}
      {failure !== null && failure !== 'future' && (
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
          disabled={saving.isPending}
          onClick={() => onClose({ kind: 'cancelled' })}
        >
          {text.cancel}
        </Button>
        <Button type="submit" disabled={saving.isPending}>
          {saving.isPending ? text.saving : text.save}
        </Button>
      </div>
    </form>
  );
}
