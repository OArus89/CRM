import { describe, expect, it } from 'vitest';
import { isServiceUnit, SERVICE_UNITS } from './services.ts';

describe('the units of a service', () => {
  it('are known by their codes, and no other value is one', () => {
    for (const unit of SERVICE_UNITS) expect(isServiceUnit(unit)).toBe(true);
    expect(isServiceUnit('litre')).toBe(false);
    expect(isServiceUnit('Hour')).toBe(false);
    expect(isServiceUnit('toString')).toBe(false);
  });
});
