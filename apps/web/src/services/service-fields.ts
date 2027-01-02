import type { CreateServiceRequest, Service, UpdateServiceRequest } from '@motoservice/contracts';
import { isServiceUnit, nameKey, singleLine, type ServiceUnit } from '@motoservice/domain';
import { priceInput } from './price.ts';

/** The unit a new service starts with: the job as a whole (docs/modules/services.md, Rules). */
const FIRST_UNIT: ServiceUnit = 'service';

/** What the form's fields hold, as typed. */
export interface Values {
  readonly name: string;
  readonly category: string;
  readonly price: string;
  /** A unit's code. One this client doesn't know stays as it is, unless the user picks another. */
  readonly unit: string;
  readonly description: string;
}

/** The fields of a new service, as the form starts them. */
export const NEW_VALUES: Values = {
  name: '',
  category: '',
  price: '',
  unit: FIRST_UNIT,
  description: '',
};

/** The fields of SERVICE, as the form starts from them. */
export function valuesOf(service: Service): Values {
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
export function fieldsOf(values: Values, price: number) {
  return {
    name: singleLine(values.name),
    category: lineOrNull(values.category),
    description: singleLine(values.description) === '' ? null : values.description,
    price,
    unit: values.unit,
  };
}

export type Fields = ReturnType<typeof fieldsOf>;

const FIELD_NAMES = Object.keys(fieldsOf(NEW_VALUES, 0)) as (keyof Fields)[];

/** Whether ONE and OTHER are the same request: the same input, however it was typed. */
export function sameFields(one: Fields, other: Fields): boolean {
  return FIELD_NAMES.every((name) => one[name] === other[name]);
}

/** The fields AFTER changes from BEFORE: an edit sends only those. */
export function changesOf(before: Fields, after: Fields): Partial<Fields> {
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
export function holds(service: Service, changes: Partial<Fields>): boolean {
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

/** The request that creates a service with FIELDS. */
export function createRequest(fields: Fields): CreateServiceRequest {
  return { ...fields, unit: knownUnit(fields.unit) };
}

/** The edit that sends CHANGES, as of VERSION. */
export function updateRequest(version: number, changes: Partial<Fields>): UpdateServiceRequest {
  const { unit, ...rest } = changes;
  return { version, ...rest, ...(unit !== undefined && { unit: knownUnit(unit) }) };
}

/** The name and category, as keys, that the server said an active service has already. */
export interface Taken {
  readonly name: string;
  readonly category: string;
}

/** What a save of FIELDS refused with SERVICE_NAME_TAKEN was refused for. */
export function takenOf(fields: Pick<Fields, 'name' | 'category'>): Taken {
  return { name: nameKey(fields.name), category: categoryKey(fields.category) };
}

/** Whether VALUES still hold the name and category that TAKEN was found for, however typed. */
export function stillTaken(taken: Taken | null, values: Values): boolean {
  return (
    taken !== null &&
    taken.name === nameKey(values.name) &&
    taken.category === categoryKey(lineOrNull(values.category))
  );
}
