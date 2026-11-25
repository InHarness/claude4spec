// @vitest-environment happy-dom
/**
 * 2.1.103 — M65 L5 `4e4yjrq8` „Stan”: the query keys `['implementations']`
 * (list) and `['implementation', id]` (detail), and the event map — a
 * `file:changed` under `.claude4spec/implementations/` invalidates
 * `['implementation']` and `['implementations']`; M65 has no other file
 * reaction (L7 `omy0eneq`).
 */
import { describe, expect, it } from 'vitest';
import {
  hasCodeWriteCapability,
  implementationInvalidationFor,
  implementationOfBrief,
  implementationQueryKey,
  IMPLEMENTATIONS_QUERY_KEY,
  specPatchUrl,
} from './implementations-api.js';

describe('M65 client state (4e4yjrq8, omy0eneq)', () => {
  it('[section:4e4yjrq8] the queries are `[\'implementations\']` and `[\'implementation\', id]`; a file:changed under .claude4spec/implementations/ invalidates both prefixes', () => {
    expect(IMPLEMENTATIONS_QUERY_KEY).toEqual(['implementations']);
    expect(implementationQueryKey('2-1-102-to-2-1-103')).toEqual(['implementation', '2-1-102-to-2-1-103']);
    const keys = implementationInvalidationFor({ kind: 'file:changed', rootId: 'sources', path: '.claude4spec/implementations/2-1-102-to-2-1-103.json' } as never);
    expect(keys).toEqual([['implementation'], ['implementations']]);
    // a nested code root path is the same directory
    expect(implementationInvalidationFor({ kind: 'file:changed', path: 'apps/x/.claude4spec/implementations/a.json' })).toHaveLength(2);
  });

  it('[section:omy0eneq] nothing else is a reaction of the module: another path, or another event, invalidates nothing', () => {
    expect(implementationInvalidationFor({ kind: 'file:changed', path: 'src/a.ts' })).toEqual([]);
    expect(implementationInvalidationFor({ kind: 'file:changed', path: '.claude4spec/config.json' })).toEqual([]);
    expect(implementationInvalidationFor({ kind: 'briefs:changed', path: '.claude4spec/implementations/a.json' })).toEqual([]);
    expect(implementationInvalidationFor({ kind: 'file:changed' })).toEqual([]);
  });

  it('[section:4e4yjrq8] the fragment and the views need code-write — an absent capability list is not taken as present', () => {
    expect(hasCodeWriteCapability(['code-root', 'code-write'])).toBe(true);
    expect(hasCodeWriteCapability(['code-root'])).toBe(false);
    expect(hasCodeWriteCapability(undefined)).toBe(false);
  });

  it('[section:4e4yjrq8] the badge picks the brief\'s implementation still in progress over a done one; a deviation links its spec project\'s patch page', () => {
    const r = (id: string, path: string, state: 'done' | 'waiting') => ({ id, brief: { projectId: 's', path }, state, committedUnits: 0, totalUnits: 1 });
    expect(implementationOfBrief([r('a', 'a.md', 'waiting'), r('a-2', 'a.md', 'done')], { projectId: 's', path: 'a.md' })?.id).toBe('a');
    expect(implementationOfBrief([r('a', 'a.md', 'done')], { projectId: 's', path: 'a.md' })?.id).toBe('a');
    expect(implementationOfBrief([r('a', 'a.md', 'done')], { projectId: 'other', path: 'a.md' })).toBeNull();
    expect(specPatchUrl('app-spec', 'x y.md')).toBe('/p/app-spec/patches/x%2520y.md');
  });
});
