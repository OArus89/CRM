import { describe, expect, it } from 'vitest';
import { lastStableTag, nextCanaryVersion, type Commit } from './next-version.ts';

const commit = (subject: string, body = ''): Commit => ({ subject, body });

describe('lastStableTag', () => {
  it('is the highest vX.Y.Z tag, by number rather than by text', () => {
    expect(lastStableTag(['v0.9.0', 'v0.10.0', 'v0.10.1-canary.3', 'channel-canary'])).toBe(
      'v0.10.0',
    );
  });

  it('is undefined before the first stable release', () => {
    expect(lastStableTag(['v0.1.0-canary.1', ''])).toBeUndefined();
  });
});

describe('nextCanaryVersion', () => {
  it('starts at 0.1.0-canary.1 when the history has a feature and nothing is tagged', () => {
    expect(
      nextCanaryVersion(undefined, [], [commit('feat(server): pairing'), commit('docs: x')]),
    ).toBe('0.1.0-canary.1');
  });

  it('bumps the patch for fixes and anything else', () => {
    expect(
      nextCanaryVersion('v1.2.3', ['v1.2.3'], [commit('fix: x'), commit('chore(ci): y')]),
    ).toBe('1.2.4-canary.1');
  });

  it('bumps the minor for a feature', () => {
    expect(
      nextCanaryVersion('v1.2.3', ['v1.2.3'], [commit('fix: x'), commit('feat(web): y')]),
    ).toBe('1.3.0-canary.1');
  });

  it('bumps the major for a breaking change, marked by ! or a footer', () => {
    expect(nextCanaryVersion('v1.2.3', [], [commit('refactor(api)!: drop v1')])).toBe(
      '2.0.0-canary.1',
    );
    expect(
      nextCanaryVersion('v1.2.3', [], [commit('feat: y', 'Text.\n\nBREAKING CHANGE: v1 is gone')]),
    ).toBe('2.0.0-canary.1');
  });

  it('bumps only the minor for a breaking change before 1.0.0', () => {
    expect(nextCanaryVersion('v0.4.1', [], [commit('feat!: new schema')])).toBe('0.5.0-canary.1');
  });

  it('numbers the canaries of one version on from the highest tagged', () => {
    const tags = ['v1.2.3', 'v1.2.4-canary.1', 'v1.2.4-canary.7', 'v1.3.0-canary.9'];
    expect(nextCanaryVersion('v1.2.3', tags, [commit('fix: x')])).toBe('1.2.4-canary.8');
  });

  it('starts the count again when a feature moves the version on', () => {
    const tags = ['v1.2.3', 'v1.2.4-canary.7'];
    expect(nextCanaryVersion('v1.2.3', tags, [commit('fix: x'), commit('feat: y')])).toBe(
      '1.3.0-canary.1',
    );
  });

  it('refuses a canary past the 998 a version code allows', () => {
    expect(() => nextCanaryVersion('v1.2.3', ['v1.2.4-canary.998'], [commit('fix: x')])).toThrow(
      'release it as stable first',
    );
  });

  it('bumps the patch when nothing was committed since the stable tag', () => {
    expect(nextCanaryVersion('v1.2.3', ['v1.2.3'], [])).toBe('1.2.4-canary.1');
  });
});
