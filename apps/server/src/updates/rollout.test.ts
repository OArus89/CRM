import { describe, expect, it } from 'vitest';
import { inRollout } from './rollout.ts';

const ids = Array.from(
  { length: 1000 },
  (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
);

describe('inRollout', () => {
  it('includes no server at 0% and every server at 100%', () => {
    expect(ids.some((id) => inRollout(id, '1.2.0', 0))).toBe(false);
    expect(ids.every((id) => inRollout(id, '1.2.0', 100))).toBe(true);
  });

  it('includes about the given share of servers, and the same ones each time', () => {
    const included = ids.filter((id) => inRollout(id, '1.2.0', 20));

    expect(included.length).toBeGreaterThan(150);
    expect(included.length).toBeLessThan(250);
    expect(ids.filter((id) => inRollout(id, '1.2.0', 20))).toEqual(included);
  });

  it('draws other servers first for another version', () => {
    const first = ids.filter((id) => inRollout(id, '1.2.0', 20));
    const next = ids.filter((id) => inRollout(id, '1.3.0', 20));

    expect(next).not.toEqual(first);
  });
});
