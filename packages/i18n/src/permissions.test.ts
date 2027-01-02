import { PERMISSIONS } from '@motoservice/domain';
import { describe, expect, it } from 'vitest';
import { ru } from './ru.ts';

describe('the names of the permission codes', () => {
  const areas = Object.values(ru.app.permissions.areas);
  const named: readonly string[] = areas.flatMap((area) => Object.keys(area.codes));

  it('name every code of the catalog, and no other', () => {
    expect([...named].sort()).toEqual([...PERMISSIONS].sort());
  });

  it('put each code in one area', () => {
    expect(new Set(named).size).toBe(named.length);
  });

  it('give every area and every code a name of its own', () => {
    const areaNames = areas.map((area) => area.name);
    expect(new Set(areaNames).size).toBe(areaNames.length);
    const codeNames = areas.flatMap((area): string[] => Object.values(area.codes));
    for (const name of [...areaNames, ...codeNames]) expect(name.trim()).not.toBe('');
    expect(new Set(codeNames).size).toBe(codeNames.length);
  });
});
