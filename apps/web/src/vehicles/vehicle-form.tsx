import type { Vehicle, VehicleDuplicatesRequest } from '@motoservice/contracts';
import {
  ENGINE_CC_MAX,
  ENGINE_CC_MIN,
  isVehicleCategory,
  MILEAGE_UNITS,
  READING_REASON_MAX_LENGTH,
  singleLine,
  VEHICLE_CATEGORIES,
  VEHICLE_COLOR_MAX_LENGTH,
  VEHICLE_MAKE_MAX_LENGTH,
  VEHICLE_MODEL_MAX_LENGTH,
  VEHICLE_NOTES_MAX_LENGTH,
  VEHICLE_REGISTRATION_MAX_LENGTH,
  VEHICLE_VIN_MAX_LENGTH,
  VEHICLE_YEAR_MIN,
  vinKey,
  vinWarning,
  wallClock,
  type MileageUnit,
  type VehicleCategory,
} from '@motoservice/domain';
import { fill, formatInteger, ru } from '@motoservice/i18n';
import { Alert, Button, cn, Field, Input, Radio, Select, Textarea } from '@motoservice/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { isRefusal, isTransient, ServerUnreachableError } from '../api/client.ts';
import {
  createVehicle,
  findVehicleDuplicates,
  updateVehicle,
  vehicleQuery,
} from '../api/vehicles.ts';
import { useSignedIn } from '../auth/signed-in.ts';
import { useFirstInvalidFocus } from '../forms/use-first-invalid-focus.ts';
import { workshopTimeZone } from '../setup/time-zones.ts';
import { ClientPicker, type PickedClient } from './client-picker.tsx';
import { DuplicatesDialog, type FoundDuplicates } from './duplicates-dialog.tsx';
import { categoryName, unitName } from './vehicle-text.ts';

/** What the form's fields hold, as typed. */
interface Values {
  readonly client: PickedClient | null;
  readonly category: VehicleCategory;
  readonly make: string;
  readonly model: string;
  readonly year: string;
  readonly vin: string;
  readonly registration: string;
  readonly engineCc: string;
  readonly color: string;
  readonly mileageUnit: MileageUnit;
  readonly notes: string;
  /** Why the mileage unit changes after mileage readings: asked for, and sent, only then. */
  readonly reason: string;
}

function newValues(client: PickedClient | null, vin: string): Values {
  return {
    client,
    category: 'motorcycle',
    make: '',
    model: '',
    year: '',
    vin,
    registration: '',
    engineCc: '',
    color: '',
    mileageUnit: 'km',
    notes: '',
    reason: '',
  };
}

function valuesOf(vehicle: Vehicle): Values {
  return {
    client: { id: vehicle.clientId, name: vehicle.clientName, phone: null },
    // A category or unit the form doesn't know shows as the nearest it does, and stays as it is
    // unless the user changes it: an edit sends only what changed.
    category: isVehicleCategory(vehicle.category) ? vehicle.category : 'other',
    make: vehicle.make ?? '',
    model: vehicle.model ?? '',
    year: vehicle.year === null ? '' : String(vehicle.year),
    vin: vehicle.vin ?? '',
    registration: vehicle.registration ?? '',
    engineCc: vehicle.engineCc === null ? '' : String(vehicle.engineCc),
    color: vehicle.color ?? '',
    mileageUnit: vehicle.mileageUnit === 'mi' ? 'mi' : 'km',
    notes: vehicle.notes ?? '',
    reason: '',
  };
}

/** A one-line field as the server keeps it: without what shows as nothing, or null when blank. */
function lineOrNull(text: string): string | null {
  const line = singleLine(text);
  return line === '' ? null : line;
}

/** A whole number as typed, which problemsOf has checked, or null when blank. */
const numberOrNull = (text: string): number | null =>
  text.trim() === '' ? null : Number(text.trim());

/**
 * The fields as the server keeps them: the one-line ones cleaned as it cleans them, the VIN and the
 * registration number in capitals, the notes as typed, and blank as null.
 */
function fieldsOf(values: Values) {
  return {
    clientId: values.client?.id ?? '',
    category: values.category,
    make: singleLine(values.make),
    model: lineOrNull(values.model),
    year: numberOrNull(values.year),
    vin: lineOrNull(values.vin)?.toUpperCase() ?? null,
    registration: lineOrNull(values.registration)?.toUpperCase() ?? null,
    engineCc: numberOrNull(values.engineCc),
    color: lineOrNull(values.color),
    mileageUnit: values.mileageUnit,
    notes: singleLine(values.notes) === '' ? null : values.notes,
  };
}

type Fields = ReturnType<typeof fieldsOf>;

const FIELD_NAMES = Object.keys(fieldsOf(newValues(null, ''))) as (keyof Fields)[];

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

/** Whether VEHICLE, as the server has it, holds CHANGES. */
function holds(vehicle: Vehicle, changes: Partial<Fields>): boolean {
  const now = fieldsOf(valuesOf(vehicle));
  return FIELD_NAMES.every((name) => !(name in changes) || changes[name] === now[name]);
}

const WHOLE = /^\d+$/;

/** Whether TEXT is a whole number from MIN to MAX. */
function wholeWithin(text: string, min: number, max: number): boolean {
  const trimmed = text.trim();
  return WHOLE.test(trimmed) && Number(trimmed) >= min && Number(trimmed) <= max;
}

interface Problems {
  readonly client?: string;
  readonly make?: string;
  readonly year?: string;
  readonly engineCc?: string;
  readonly reason?: string;
}

/**
 * What keeps VALUES from being saved: the client and the make are required (spec §19 Q15 is open),
 * a year runs from 1900 to MAX_YEAR, and a unit change after mileage readings needs a reason when
 * REASON_NEEDED.
 */
function problemsOf(values: Values, maxYear: number, reasonNeeded: boolean): Problems {
  const text = ru.app.vehicles.form;
  return {
    ...(values.client === null && { client: text.clientRequired }),
    ...(singleLine(values.make) === '' && { make: ru.app.form.required }),
    ...(values.year.trim() !== '' &&
      !wholeWithin(values.year, VEHICLE_YEAR_MIN, maxYear) && {
        year: fill(text.yearInvalid, { min: VEHICLE_YEAR_MIN, max: maxYear }),
      }),
    ...(values.engineCc.trim() !== '' &&
      !wholeWithin(values.engineCc, ENGINE_CC_MIN, ENGINE_CC_MAX) && {
        engineCc: fill(text.engineCcInvalid, {
          min: formatInteger(ENGINE_CC_MIN),
          max: formatInteger(ENGINE_CC_MAX),
        }),
      }),
    ...(reasonNeeded && singleLine(values.reason) === '' && { reason: ru.app.form.required }),
  };
}

/** What the form says about the VIN typed: a warning, which never keeps it from being saved. */
function vinWarningText(vin: string): string | undefined {
  const warning = vinWarning(vin);
  if (warning === 'forbidden_letters') return ru.app.vehicles.form.vinForbiddenLetters;
  if (warning === 'check_digit') return ru.app.vehicles.form.vinCheckDigit;
  return undefined;
}

/**
 * One try at saving FIELDS. Its Idempotency-Key lets the server answer a retry after a lost answer
 * with the vehicle the first try made, so it goes with these fields and no others: other input is
 * another request, and the same input again, even typed anew, is a retry of it
 * (docs/modules/vehicles.md, Retries).
 */
interface Attempt {
  readonly fields: Fields;
  readonly key: string;
  /** The user chose to save despite a duplicate VIN: every retry says so, as the first did. */
  readonly confirmed: boolean;
  /**
   * A save got no answer, or a server error that a proxy may give after the server saved, so it
   * may have gone through: a retry goes straight to the server, whose answer is then the vehicle
   * already made, rather than to the duplicate check, which would find that vehicle and warn about
   * it. An edit's retry takes the vehicle as it is then for its own save, if it holds the change.
   */
  readonly uncertain: boolean;
}

function newAttempt(fields: Fields): Attempt {
  return { fields, key: crypto.randomUUID(), confirmed: false, uncertain: false };
}

type Outcome =
  | { readonly kind: 'saved'; readonly vehicle: Vehicle }
  | { readonly kind: 'duplicates'; readonly found: FoundDuplicates };

type Failure =
  | 'unreachable'
  | 'failed'
  | 'conflict'
  | 'archived'
  | 'clientArchived'
  | 'clientNotFound'
  | 'forbidden';

function failureOf(error: unknown): Failure {
  if (error instanceof ServerUnreachableError) return 'unreachable';
  if (isRefusal(error, 'CONFLICT')) return 'conflict';
  if (isRefusal(error, 'VEHICLE_ARCHIVED')) return 'archived';
  if (isRefusal(error, 'CLIENT_ARCHIVED')) return 'clientArchived';
  if (isRefusal(error, 'CLIENT_NOT_FOUND')) return 'clientNotFound';
  if (isRefusal(error, 'FORBIDDEN')) return 'forbidden';
  return 'failed';
}

/**
 * The form that creates a vehicle, or edits VEHICLE (docs/modules/vehicles.md, Web). It warns
 * about a VIN that looks wrong, asks the duplicate check before saving, and shows success only
 * once the server has saved: a failure keeps what was typed (spec §15 case 11).
 */
export function VehicleForm({
  vehicle,
  initialClient = null,
  initialVin = '',
  onSaved,
  onCancel,
  onReload,
}: {
  /** The vehicle to edit, as the form starts from it; none to create one. */
  readonly vehicle?: Vehicle;
  /** A new vehicle's client, such as the one whose card the form was opened from. */
  readonly initialClient?: PickedClient | null;
  /** A new vehicle's VIN, such as one scanned that matched no vehicle. */
  readonly initialVin?: string;
  readonly onSaved: (vehicle: Vehicle) => void;
  readonly onCancel: () => void;
  /**
   * Reads the vehicle again and starts the form over from it, after someone else changed it:
   * false when it couldn't be read, and the form stays as it is.
   */
  readonly onReload?: () => Promise<boolean>;
}) {
  const { session } = useSignedIn();
  const queryClient = useQueryClient();
  const canCheck = session.permissions.includes('vehicles.read');
  const canSearchClients = session.permissions.includes('clients.read');
  const canLower = session.permissions.includes('readings.lower');
  // What the form started from, and the version it saves against: a vehicle read again
  // meanwhile never moves them, so that someone else's change answers CONFLICT.
  const [base] = useState(vehicle);
  const [initial] = useState(() =>
    base === undefined ? newValues(initialClient, initialVin) : valuesOf(base),
  );
  const [maxYear] = useState(
    () => Number(wallClock(Date.now(), workshopTimeZone(session)).date.slice(0, 4)) + 1,
  );
  const [values, setValues] = useState(initial);
  const [checked, setChecked] = useState(false);
  // The server wants a reason for the unit change, though the vehicle had no mileage readings
  // when the form read it: they came meanwhile.
  const [reasonDemanded, setReasonDemanded] = useState(false);
  const [found, setFound] = useState<FoundDuplicates | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [reloading, setReloading] = useState<'no' | 'yes' | 'failed'>('no');
  const attempt = useRef<Attempt | null>(null);
  const [form, focusFirstInvalid] = useFirstInvalidFocus();
  const text = ru.app.vehicles.form;

  const unitChanged = base !== undefined && values.mileageUnit !== initial.mileageUnit;
  const unitNeedsReason = unitChanged && (base.hasMileageReadings || reasonDemanded);
  const unitForbidden = unitNeedsReason && !canLower;

  const change = (patch: Partial<Values>) => setValues((previous) => ({ ...previous, ...patch }));

  /** What the duplicate check is asked: an edit asks only about a VIN it changed. */
  const duplicateRequest = (fields: Fields): VehicleDuplicatesRequest | null => {
    if (fields.vin === null || vinKey(fields.vin) === null) return null;
    if (base === undefined) return { vin: fields.vin };
    if (vinKey(fields.vin) === vinKey(base.vin ?? '')) return null;
    return { vin: fields.vin, exceptVehicleId: base.id };
  };

  /** The matches to show after the save's own check found one: null when they can't be listed. */
  const listAgain = async (request: VehicleDuplicatesRequest | null): Promise<FoundDuplicates> => {
    if (!canCheck || request === null) return { matches: null };
    try {
      const matches = await findVehicleDuplicates(request);
      return { matches: matches.length > 0 ? matches : null };
    } catch {
      return { matches: null };
    }
  };

  const save = async ({ fields, key, confirmed, uncertain }: Attempt): Promise<Vehicle> => {
    const confirmation = confirmed ? { confirmDuplicate: true } : {};
    if (base === undefined) return createVehicle({ ...fields, ...confirmation }, key);
    const changes = changesOf(fieldsOf(initial), fields);
    const changed = Object.keys(changes).length > 0;
    try {
      // Sent even with no change, as the version alone: only the server can say that the vehicle
      // is still as the form read it, not changed or archived since (spec §15 case 11).
      return await updateVehicle(base.id, {
        version: base.version,
        ...changes,
        ...(unitNeedsReason && { reason: values.reason.trim() }),
        ...confirmation,
      });
    } catch (error) {
      // A retry after a lost answer: if the first try saved, the version moved on, and the vehicle
      // as it is now holds the change, the user's own rather than someone else's. An edit with no
      // change saves nothing, so its CONFLICT is never its own doing.
      if (uncertain && changed && isRefusal(error, 'CONFLICT')) {
        const now = await queryClient.fetchQuery({ ...vehicleQuery(base.id), staleTime: 0 });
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
        const matches = await findVehicleDuplicates(request);
        if (matches.length > 0) return { kind: 'duplicates', found: { matches } };
      }
      try {
        return { kind: 'saved', vehicle: await save(current) };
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
      onSaved(outcome.vehicle);
    },
    onError: (error) => {
      setFound(null);
      if (isRefusal(error, 'REASON_REQUIRED')) {
        // The reason field shows, and says it is needed.
        setReasonDemanded(true);
        focusFirstInvalid();
        return;
      }
      setFailure(failureOf(error));
    },
  });

  const problems = checked ? problemsOf(values, maxYear, unitNeedsReason && canLower) : {};
  // The input stays as it was sent until the server answers.
  const busy = saving.isPending;
  const vinWarning = vinWarningText(values.vin);

  const reload = (reloadVehicle: () => Promise<boolean>) => {
    setReloading('yes');
    void reloadVehicle().then((reloaded) => {
      // Read again, the form starts over; else it stays as it is, with what was typed.
      if (!reloaded) setReloading('failed');
    });
  };

  // A scanner ends a VIN with Enter, which must not save the form half filled.
  const keepEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') event.preventDefault();
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    const blocking = problemsOf(values, maxYear, unitNeedsReason && canLower);
    if (Object.keys(blocking).length > 0 || unitForbidden) {
      focusFirstInvalid();
      return;
    }
    saving.mutate(false);
  };

  const failureText = (shown: Failure): string => {
    switch (shown) {
      case 'unreachable':
        return text.unreachable;
      case 'archived':
        return text.archived;
      case 'clientArchived':
        return text.clientArchived;
      case 'clientNotFound':
        return text.clientNotFound;
      case 'forbidden':
        if (unitChanged) return text.unitForbidden;
        return base === undefined ? text.noCreatePermission : text.noEditPermission;
      default:
        return text.failed;
    }
  };

  return (
    <>
      <form ref={form} noValidate onSubmit={submit} className="max-w-xl space-y-4">
        <ClientPicker
          value={values.client}
          onChange={(client) => change({ client })}
          canSearch={canSearchClients}
          disabled={busy}
          error={problems.client}
        />
        <Field label={text.category}>
          {(control) => (
            <Select
              {...control}
              value={values.category}
              disabled={busy}
              onChange={(event) => {
                const category = event.target.value;
                if (isVehicleCategory(category)) change({ category });
              }}
            >
              {VEHICLE_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {categoryName(category)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={text.make} error={problems.make}>
          {(control) => (
            <Input
              {...control}
              value={values.make}
              maxLength={VEHICLE_MAKE_MAX_LENGTH}
              aria-required="true"
              readOnly={busy}
              autoComplete="off"
              onChange={(event) => change({ make: event.target.value })}
            />
          )}
        </Field>
        <Field label={text.model}>
          {(control) => (
            <Input
              {...control}
              value={values.model}
              maxLength={VEHICLE_MODEL_MAX_LENGTH}
              readOnly={busy}
              autoComplete="off"
              onChange={(event) => change({ model: event.target.value })}
            />
          )}
        </Field>
        <Field label={text.year} error={problems.year}>
          {(control) => (
            <Input
              {...control}
              inputMode="numeric"
              value={values.year}
              maxLength={4}
              readOnly={busy}
              autoComplete="off"
              onChange={(event) => change({ year: event.target.value })}
            />
          )}
        </Field>
        <Field label={text.vin}>
          {(control) => (
            <div>
              <Input
                {...control}
                aria-describedby={`${control.id}-warning`}
                value={values.vin}
                maxLength={VEHICLE_VIN_MAX_LENGTH}
                readOnly={busy}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                onKeyDown={keepEnter}
                onChange={(event) => change({ vin: event.target.value })}
              />
              {/* Always there, so that screen readers announce the warning as it appears. */}
              <p
                id={`${control.id}-warning`}
                role="status"
                className={cn('text-sm text-muted-foreground', vinWarning !== undefined && 'mt-2')}
              >
                {vinWarning}
              </p>
            </div>
          )}
        </Field>
        <Field label={text.registration}>
          {(control) => (
            <Input
              {...control}
              value={values.registration}
              maxLength={VEHICLE_REGISTRATION_MAX_LENGTH}
              readOnly={busy}
              autoComplete="off"
              onChange={(event) => change({ registration: event.target.value })}
            />
          )}
        </Field>
        <Field label={text.engineCc} error={problems.engineCc}>
          {(control) => (
            <Input
              {...control}
              inputMode="numeric"
              value={values.engineCc}
              maxLength={5}
              readOnly={busy}
              autoComplete="off"
              onChange={(event) => change({ engineCc: event.target.value })}
            />
          )}
        </Field>
        <Field label={text.color}>
          {(control) => (
            <Input
              {...control}
              value={values.color}
              maxLength={VEHICLE_COLOR_MAX_LENGTH}
              readOnly={busy}
              autoComplete="off"
              onChange={(event) => change({ color: event.target.value })}
            />
          )}
        </Field>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{text.mileageUnit}</legend>
          <div className="flex flex-wrap gap-x-6">
            {MILEAGE_UNITS.map((unit) => (
              <label key={unit} className="flex h-11 items-center gap-2">
                <Radio
                  name="mileage-unit"
                  value={unit}
                  checked={values.mileageUnit === unit}
                  disabled={busy}
                  onChange={() => change({ mileageUnit: unit })}
                />
                {unitName(unit)}
              </label>
            ))}
          </div>
          {unitForbidden && (
            <p role="alert" className="text-sm text-destructive">
              {text.unitForbidden}
            </p>
          )}
        </fieldset>
        {unitNeedsReason && canLower && (
          <Field label={text.unitReason} hint={text.unitReasonHint} error={problems.reason}>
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
        <Field label={text.notes}>
          {(control) => (
            <Textarea
              {...control}
              value={values.notes}
              maxLength={VEHICLE_NOTES_MAX_LENGTH}
              readOnly={busy}
              onChange={(event) => change({ notes: event.target.value })}
            />
          )}
        </Field>
        {failure === 'conflict' ? (
          <Alert variant="destructive" className="space-y-3">
            <p>{text.conflict}</p>
            {reloading === 'failed' && <p>{ru.app.vehicles.card.loadFailed}</p>}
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
