import { describe, it, expect } from 'vitest';
import { accessEntryStatus, type AccessEntryStatusInput } from './entry-status.js';
import type { ProjectBuildState } from '../workspace/context-cache.js';

/**
 * 2.2.8 (M64 `d6q5w2hz`, `ukz30svw`): the status chain of an access entry —
 * `not-in-workspace` first, then the build states, then a missing subject /
 * no release, then `ready`.
 */
const caps = {
  spec: new Set(['pages', 'skills']),
  codebase: new Set(['sources']),
} as Record<string, ReadonlySet<string>>;

function input(over: Partial<AccessEntryStatusInput> = {}, states: Record<string, ProjectBuildState> = {}): AccessEntryStatusInput {
  return {
    workspaceProjects: [
      { id: 'spec-a' },
      { id: 'code-b', projectType: 'codebase' },
      { id: 'odd', projectType: 'unknown-type' },
    ],
    states: new Map(Object.entries(states)),
    capabilitiesOfCopy: (t) => caps[t ?? 'spec'] ?? null,
    ...over,
  };
}

describe('accessEntryStatus (2.2.8, M64 status chain)', () => {
  it('[ac:2.7-05] an id outside the workspace is `not-in-workspace`, before any other condition', () => {
    expect(accessEntryStatus('gone', input({ subject: 'pages', readyReleaseCount: () => 3 }, { gone: 'ready' }))).toBe(
      'not-in-workspace',
    );
  });

  it('a project without a state, queued or building is `building`', () => {
    expect(accessEntryStatus('spec-a', input())).toBe('building');
    expect(accessEntryStatus('spec-a', input({}, { 'spec-a': 'queued' }))).toBe('building');
    expect(accessEntryStatus('spec-a', input({}, { 'spec-a': 'building' }))).toBe('building');
  });

  it('the build outcomes `needs-activation` and `failed`; an unknown type never builds to ready', () => {
    expect(accessEntryStatus('spec-a', input({}, { 'spec-a': 'needs-activation' }))).toBe('needs-activation');
    expect(accessEntryStatus('spec-a', input({}, { 'spec-a': 'failed' }))).toBe('failed');
    expect(accessEntryStatus('odd', input({}, { odd: 'ready' }))).toBe('failed');
  });

  it('a ready project without the card subject, or without a release when one is needed, is `no-releases`', () => {
    expect(accessEntryStatus('code-b', input({ subject: 'pages' }, { 'code-b': 'ready' }))).toBe('no-releases');
    expect(accessEntryStatus('spec-a', input({ subject: 'pages', readyReleaseCount: () => 0 }, { 'spec-a': 'ready' }))).toBe(
      'no-releases',
    );
    expect(accessEntryStatus('spec-a', input({ subject: 'pages', readyReleaseCount: () => null }, { 'spec-a': 'ready' }))).toBe(
      'no-releases',
    );
  });

  it('otherwise `ready`; releases are not checked when the card does not need them', () => {
    expect(accessEntryStatus('spec-a', input({ subject: 'pages', readyReleaseCount: () => 1 }, { 'spec-a': 'ready' }))).toBe('ready');
    expect(accessEntryStatus('spec-a', input({ subject: 'skills' }, { 'spec-a': 'ready' }))).toBe('ready');
    expect(accessEntryStatus('code-b', input({}, { 'code-b': 'ready' }))).toBe('ready');
  });
});
