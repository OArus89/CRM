import type { Vehicle, VehicleDuplicatesRequest } from '@motoservice/contracts';
import {
  ENGINE_CC_MAX,
  ENGINE_CC_MIN,
  isVehicleCategory,
  MILEAGE_UNITS,
  READING_REASON_MAX_LENGTH,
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
import { Alert, Button, Field, Input, Radio, Select, Textarea } from '@motoservice/ui';
import { useMutation } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { isRefusal, ServerUnreachableError } from '../api/client.ts';
import { createVehicle, findVehicleDuplicates, updateVehicle } from '../api/vehicles.ts';
import { useSignedIn } from '../auth/signed-in.ts';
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

const blankAsNull = (text: string): string | null => (text.trim() === '' ? null : text);

/** A whole number as typed, which problemsOf has checked, or null when blank. */
const numberOrNull = (text: string): number | null =>
  text.trim() === '' ? null : Number(text.trim());

/** The fields as the server takes them: trimmed where it trims, and blank as null. */
function fieldsOf(values: Values) {
  return {
    clientId: values.client?.id ?? '',
    category: values.category,
    make: values.make.trim(),
    model: blankAsNull(values.model.trim()),
    year: numberOrNull(values.year),
    vin: blankAsNull(values.vin.trim()),
    registration: blankAsNull(values.registration.trim()),
    engineCc: numberOrNull(values.engineCc),
    color: blankAsNull(values.color.trim()),
    mileageUnit: values.mileageUnit,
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
    ...(values.make.trim() === '' && { make: ru.app.form.required }),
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
    ...(reasonNeeded && values.reason.trim() === '' && { reason: ru.app.form.required }),
  };
}

/** What the form says about the VIN typed: a warning, which never keeps it from being saved. */
function vinHint(vin: string): string | undefined {
  const warning = vinWarning(vin);
  if (warning === 'forbidden_letters') return ru.app.vehicles.form.vinForbiddenLetters;
  if (warning === 'check_digit') return ru.app.vehicles.form.vinCheckDigit;
  return undefined;
}

/**
 * One try at saving the input as it stands. Its Idempotency-Key lets the server answer a retry
 * after a lost answer with the vehicle the first try made, so it lasts until the input changes
 * (docs/modules/vehicles.md, Retries of a create).
 */
interface Attempt {
  readonly key: string;
  /** The user chose to save despite a duplicate VIN: every retry says so, as the first did. */
  readonly confirmed: boolean;
  /**
   * A save got no answer, and may have gone through: a retry goes straight to the server, whose
   * answer is then the vehicle already made, rather than to the duplicate check, which would find
   * that vehicle and warn about it.
   */
  readonly uncertain: boolean;
}

function newAttempt(): Attempt {
  return { key: crypto.randomUUID(), confirmed: false, uncertain: false };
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
  /** Reads the vehicle again and starts over from it, after someone else changed it. */
  readonly onReload?: () => void;
}) {
  const { session } = useSignedIn();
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
  const [firstAttempt] = useState(newAttempt);
  const attempt = useRef(firstAttempt);
  const text = ru.app.vehicles.form;

  const unitChanged = base !== undefined && values.mileageUnit !== initial.mileageUnit;
  const unitNeedsReason = unitChanged && (base.hasMileageReadings || reasonDemanded);
  const unitForbidden = unitNeedsReason && !canLower;

  const change = (patch: Partial<Values>) => {
    setValues((previous) => ({ ...previous, ...patch }));
    // Other input is another request, which the server must not take for the last one.
    attempt.current = newAttempt();
  };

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

  const save = (fields: Fields, confirmed: boolean): Promise<Vehicle> => {
    const confirmation = confirmed ? { confirmDuplicate: true } : {};
    if (base === undefined) {
      return createVehicle({ ...fields, ...confirmation }, attempt.current.key);
    }
    const changes = changesOf(fieldsOf(initial), fields);
    if (Object.keys(changes).length === 0) return Promise.resolve(base);
    return updateVehicle(base.id, {
      version: base.version,
      ...changes,
      ...(unitNeedsReason && { reason: values.reason.trim() }),
      ...confirmation,
    });
  };

  const saving = useMutation({
    mutationFn: async (confirm: boolean): Promise<Outcome> => {
      if (confirm) attempt.current = { ...attempt.current, confirmed: true };
      const { confirmed, uncertain } = attempt.current;
      const fields = fieldsOf(values);
      const request = duplicateRequest(fields);
      if (!confirmed && !uncertain && canCheck && request !== null) {
        const matches = await findVehicleDuplicates(request);
        if (matches.length > 0) return { kind: 'duplicates', found: { matches } };
      }
      try {
        return { kind: 'saved', vehicle: await save(fields, confirmed) };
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
      onSaved(outcome.vehicle);
    },
    onError: (error) => {
      setFound(null);
      if (isRefusal(error, 'REASON_REQUIRED')) {
        // The reason field shows, and says it is needed.
        setReasonDemanded(true);
        return;
      }
      setFailure(failureOf(error));
    },
  });

  const problems = checked ? problemsOf(values, maxYear, unitNeedsReason && canLower) : {};

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    const blocking = problemsOf(values, maxYear, unitNeedsReason && canLower);
    if (Object.keys(blocking).length > 0 || unitForbidden) return;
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
      <form noValidate onSubmit={submit} className="max-w-xl space-y-4">
        <ClientPicker
          value={values.client}
          onChange={(client) => change({ client })}
          canSearch={canSearchClients}
          error={problems.client}
        />
        <Field label={text.category}>
          {(control) => (
            <Select
              {...control}
              value={values.category}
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
              autoComplete="off"
              onChange={(event) => change({ year: event.target.value })}
            />
          )}
        </Field>
        <Field label={text.vin} hint={vinHint(values.vin)}>
          {(control) => (
            <Input
              {...control}
              value={values.vin}
              maxLength={VEHICLE_VIN_MAX_LENGTH}
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              onChange={(event) => change({ vin: event.target.value })}
            />
          )}
        </Field>
        <Field label={text.registration}>
          {(control) => (
            <Input
              {...control}
              value={values.registration}
              maxLength={VEHICLE_REGISTRATION_MAX_LENGTH}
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
          failure !== null && <Alert variant="destructive">{failureText(failure)}</Alert>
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
