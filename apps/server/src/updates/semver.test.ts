import { describe, expect, it } from 'vitest';
import { compareVersions, VERSION_PATTERN } from './semver.ts';

describe('compareVersions', () => {
  // The same pairs as install.sh's compare_versions (host/install-script.test.ts).
  it.each([
    ['1.0.0', '1.0.0', 0],
    ['1.0.0', '1.0.1', -1],
    ['1.1.0', '1.0.9', 1],
    ['2.0.0', '10.0.0', -1],
    ['1.0.0-canary.2', '1.0.0', -1],
    ['1.0.0', '1.0.0-canary.2', 1],
    ['0.1.0-canary.1', '0.1.0-canary.2', -1],
    ['0.1.0-canary.10', '0.1.0-canary.9', 1],
    ['0.0.0-dev', '0.1.0-canary.1', -1],
    ['1.0.0-alpha', '1.0.0-alpha.1', -1],
    ['1.0.0-1', '1.0.0-alpha', -1],
    ['1.0.0-beta', '1.0.0-alpha', 1],
  ])('compares %s with %s as %i, by SemVer precedence', (a, b, order) => {
    expect(compareVersions(a, b)).toBe(order);
  });

  it('refuses what is not a release version', () => {
    expect(() => compareVersions('1.0', '1.0.0')).toThrow('1.0 is not a release version');
    expect(VERSION_PATTERN.test('1.0.0-canary.3')).toBe(true);
    expect(VERSION_PATTERN.test('v1.0.0')).toBe(false);
  });
});
