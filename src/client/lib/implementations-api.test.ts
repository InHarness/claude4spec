// @vitest-environment happy-dom
/**
 * M65 — the gate of the `Implement` action: the subjects `sources` +
 * `commands` + `briefs` the module requires (`kku0ujzx`). 2.1.115: the root
 * kind `implementations`, its query keys and its `file:changed` event map are
 * gone; no root of that kind is registered.
 */
import { describe, expect, it } from 'vitest';
import { hasBriefImplementationSubjects } from './implementations-api.js';
import { codeRootsFor } from '../../shared/root-kinds.js';

describe('M65 client state', () => {
  it('[section:kku0ujzx] the Implement action needs the subjects sources + commands + briefs — an absent list is not taken as present', () => {
    expect(hasBriefImplementationSubjects(['sources', 'briefs', 'commands'])).toBe(true);
    expect(hasBriefImplementationSubjects(['sources', 'briefs'])).toBe(false);
    expect(hasBriefImplementationSubjects(['sources', 'commands'])).toBe(false);
    expect(hasBriefImplementationSubjects(['sources'])).toBe(false);
    expect(hasBriefImplementationSubjects([])).toBe(false);
    expect(hasBriefImplementationSubjects(null)).toBe(false);
    expect(hasBriefImplementationSubjects(undefined)).toBe(false);
  });

  it('brief implementation brings no root: the code roots of such a project hold no `implementations` kind', () => {
    const kinds = codeRootsFor(new Set(['sources', 'commands', 'briefs'])).map((r) => r.kind as string);
    expect(kinds).not.toContain('implementations');
  });
});
