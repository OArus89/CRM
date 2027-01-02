import type { Service } from '@motoservice/contracts';
import { describe, expect, it } from 'vitest';
import {
  changesOf,
  createRequest,
  fieldsOf,
  holds,
  NEW_VALUES,
  sameFields,
  stillTaken,
  takenOf,
  updateRequest,
  valuesOf,
  type Values,
} from './service-fields.ts';

/** A zero-width space: it shows as nothing, and the server takes it out of a one-line field. */
const ZWSP = '\u200b';

/** A service as the server sends it, with OVERRIDES. */
function service(overrides: Partial<Service> = {}): Service {
  return {
    id: 'service-1',
    name: 'Chain swap',
    category: 'Engines',
    description: null,
    price: 150_000,
    unit: 'hour',
    archivedAt: null,
    version: 3,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

/** The form's fields, with PATCH typed over those of a new service. */
const typed = (patch: Partial<Values>): Values => ({ ...NEW_VALUES, ...patch });

describe('the fields of a new service', () => {
  it('start blank, for the job as a whole', () => {
    expect(NEW_VALUES).toEqual({
      name: '',
      category: '',
      price: '',
      unit: 'service',
      description: '',
    });
  });
});

describe('valuesOf', () => {
  it('starts the form from a service: blank for what it lacks, and the price to edit', () => {
    expect(valuesOf(service())).toEqual({
      name: 'Chain swap',
      category: 'Engines',
      price: '1500,00',
      unit: 'hour',
      description: '',
    });
  });

  it('keeps a unit this client doesn’t know', () => {
    expect(valuesOf(service({ unit: 'kilogram' })).unit).toBe('kilogram');
  });
});

describe('fieldsOf', () => {
  it('keeps the one-line fields as the server keeps them, and the description as typed', () => {
    const values = typed({
      name: `  Chain${ZWSP}  swap\t`,
      category: ` Engines${ZWSP} `,
      description: '  Two lines,\nas typed  ',
      unit: 'set',
    });
    expect(fieldsOf(values, 150_000)).toEqual({
      name: 'Chain  swap',
      category: 'Engines',
      description: '  Two lines,\nas typed  ',
      price: 150_000,
      unit: 'set',
    });
  });

  it('has no category or description where they show nothing', () => {
    const fields = fieldsOf(
      typed({ name: 'Chain swap', category: ` ${ZWSP}\t`, description: ` \n${ZWSP} ` }),
      0,
    );
    expect(fields.category).toBeNull();
    expect(fields.description).toBeNull();
  });
});

describe('sameFields', () => {
  const sent = fieldsOf(typed({ name: 'Chain swap', category: 'Engines' }), 150_000);

  it('takes the same input, typed anew, for the same request', () => {
    const again = fieldsOf(typed({ name: ` Chain swap${ZWSP}`, category: 'Engines ' }), 150_000);
    expect(sameFields(sent, again)).toBe(true);
  });

  it('takes any other input for another request', () => {
    const other = (patch: Partial<Values>, price = 150_000) =>
      fieldsOf(typed({ name: 'Chain swap', category: 'Engines', ...patch }), price);
    expect(sameFields(sent, other({ name: 'chain swap' }))).toBe(false);
    expect(sameFields(sent, other({ category: 'engines' }))).toBe(false);
    expect(sameFields(sent, other({ unit: 'hour' }))).toBe(false);
    expect(sameFields(sent, other({ description: 'Synthetic' }))).toBe(false);
    expect(sameFields(sent, other({}, 150_001))).toBe(false);
  });
});

describe('changesOf', () => {
  const values = valuesOf(service());
  const before = fieldsOf(values, 150_000);

  it('is nothing for the fields as they were, however typed', () => {
    expect(
      changesOf(before, fieldsOf({ ...values, name: ` Chain swap${ZWSP} ` }, 150_000)),
    ).toEqual({});
  });

  it('takes a name in another case, or with other spacing inside it, for a change', () => {
    expect(changesOf(before, fieldsOf({ ...values, name: 'chain swap' }, 150_000))).toEqual({
      name: 'chain swap',
    });
    expect(changesOf(before, fieldsOf({ ...values, name: 'Chain  swap' }, 150_000))).toEqual({
      name: 'Chain  swap',
    });
  });

  it('is the fields that changed, and no others', () => {
    const after = fieldsOf({ ...values, category: ' ', description: 'Synthetic' }, 180_000);
    expect(changesOf(before, after)).toEqual({
      category: null,
      description: 'Synthetic',
      price: 180_000,
    });
  });
});

describe('holds', () => {
  it('finds the changes in the service as the server has it now', () => {
    expect(holds(service({ price: 180_000, version: 4 }), { price: 180_000 })).toBe(true);
    expect(holds(service(), { price: 180_000 })).toBe(false);
  });

  it('looks at the fields changed alone', () => {
    const now = service({ price: 180_000, description: 'Changed elsewhere' });
    expect(holds(now, { price: 180_000 })).toBe(true);
  });

  it('counts a category by its key, as the server may spell it as the others of it are', () => {
    expect(holds(service({ category: 'Engines' }), { category: 'engines' })).toBe(true);
    expect(holds(service({ category: 'Engines' }), { category: 'Scooters' })).toBe(false);
    expect(holds(service({ category: null }), { category: null })).toBe(true);
    expect(holds(service({ category: 'Engines' }), { category: null })).toBe(false);
    expect(holds(service({ category: null }), { category: 'Engines' })).toBe(false);
  });

  it('counts the name, the description and the unit exactly', () => {
    expect(holds(service(), { name: 'Chain swap' })).toBe(true);
    expect(holds(service(), { name: 'chain swap' })).toBe(false);
    expect(holds(service({ description: 'As typed' }), { description: 'As typed' })).toBe(true);
    expect(holds(service({ description: 'As typed' }), { description: 'as typed' })).toBe(false);
    expect(holds(service(), { description: null })).toBe(true);
    expect(holds(service({ unit: 'hour' }), { unit: 'set' })).toBe(false);
  });
});

describe('createRequest', () => {
  it('sends the fields', () => {
    const fields = fieldsOf(typed({ name: 'Chain swap', unit: 'piece' }), 75_050);
    expect(createRequest(fields)).toEqual({
      name: 'Chain swap',
      category: null,
      description: null,
      price: 75_050,
      unit: 'piece',
    });
  });

  it('never sends a unit the server would refuse', () => {
    const fields = fieldsOf(typed({ name: 'Chain swap', unit: 'kilogram' }), 0);
    expect(() => createRequest(fields)).toThrow();
  });
});

describe('updateRequest', () => {
  it('sends the version read, and the changes alone', () => {
    expect(updateRequest(3, { price: 180_000 })).toEqual({ version: 3, price: 180_000 });
    expect(updateRequest(3, { unit: 'set', category: null })).toEqual({
      version: 3,
      unit: 'set',
      category: null,
    });
  });

  it('never sends a unit the server would refuse', () => {
    expect(() => updateRequest(3, { unit: 'kilogram' })).toThrow();
  });
});

describe('stillTaken', () => {
  const taken = takenOf(fieldsOf(typed({ name: 'Chain swap', category: 'Engines' }), 0));

  it('is nothing before the server refuses a name', () => {
    expect(stillTaken(null, typed({ name: 'Chain swap', category: 'Engines' }))).toBe(false);
  });

  it('holds while the name and the category are the ones refused, however typed', () => {
    expect(stillTaken(taken, typed({ name: `  chain${ZWSP}   SWAP `, category: 'ENGINES' }))).toBe(
      true,
    );
  });

  it('holds no more once either is another', () => {
    expect(stillTaken(taken, typed({ name: 'Chain swaps', category: 'Engines' }))).toBe(false);
    expect(stillTaken(taken, typed({ name: 'Chain swap', category: 'Scooters' }))).toBe(false);
    expect(stillTaken(taken, typed({ name: 'Chain swap', category: '' }))).toBe(false);
  });

  it('holds for a name with no category while there is still none', () => {
    const uncategorized = takenOf(fieldsOf(typed({ name: 'Chain swap', category: ' ' }), 0));
    expect(stillTaken(uncategorized, typed({ name: 'Chain swap', category: ZWSP }))).toBe(true);
    expect(stillTaken(uncategorized, typed({ name: 'Chain swap', category: 'Engines' }))).toBe(
      false,
    );
  });
});
