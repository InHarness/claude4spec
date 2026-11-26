// @vitest-environment happy-dom
/**
 * 2.1.107 — M65 L5 `4e4yjrq8` „Stan”: the query keys
 * `['implementations', rootId]` (list) and `['implementation', rootId, path]`
 * (detail, `path` = `<id>.json`), and the event map — a `file:changed` in a
 * root of kind `implementations` invalidates the prefixes `['implementation']`
 * and `['implementations']`, matched by the root's kind, never by a path
 * prefix. M65 declares no file reaction of its own; it consumes the base
 * `file:changed` of the L13 implementor (L7 `omy0eneq`).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  hasCodeWriteCapability,
  implementationFilePath,
  implementationInvalidationFor,
  implementationOfBrief,
  implementationQueryKey,
  implementationsListQueryKey,
  IMPLEMENTATIONS_QUERY_KEY,
  IMPLEMENTATIONS_ROOT_ID,
  specPatchUrl,
} from './implementations-api.js';
import { setProjectRegistry } from './root-kind.js';
import { kindDeclaration } from '../../shared/root-kinds.js';

describe('M65 client state (4e4yjrq8, omy0eneq)', () => {
  beforeEach(() => setProjectRegistry([], ['code-root', 'code-write']));
  afterEach(() => setProjectRegistry(undefined, undefined));

  it('[section:4e4yjrq8] the list is `[\'implementations\', rootId]`, the detail `[\'implementation\', rootId, path]` with path `<id>.json`', () => {
    // The root id is the one the registry holds for the kind — looked up, not spelled.
    expect(kindDeclaration('implementations').capability).toBe('code-write');
    expect(IMPLEMENTATIONS_ROOT_ID).toBe('implementations');
    expect(IMPLEMENTATIONS_QUERY_KEY).toEqual(['implementations', IMPLEMENTATIONS_ROOT_ID]);
    expect(implementationsListQueryKey('other')).toEqual(['implementations', 'other']);
    expect(implementationFilePath('2-1-102-to-2-1-103')).toBe('2-1-102-to-2-1-103.json');
    expect(implementationQueryKey(IMPLEMENTATIONS_ROOT_ID, implementationFilePath('2-1-102-to-2-1-103'))).toEqual([
      'implementation',
      IMPLEMENTATIONS_ROOT_ID,
      '2-1-102-to-2-1-103.json',
    ]);
  });

  it('[section:4e4yjrq8] a file:changed in the root of kind `implementations` invalidates both prefixes', () => {
    const keys = implementationInvalidationFor({ kind: 'file:changed', rootId: IMPLEMENTATIONS_ROOT_ID, path: '2-1-102-to-2-1-103.json' } as never);
    expect(keys).toEqual([['implementation'], ['implementations']]);
    // the root's file path is irrelevant: the match is the root's kind
    expect(implementationInvalidationFor({ kind: 'file:changed', rootId: IMPLEMENTATIONS_ROOT_ID, path: 'anything' } as never)).toHaveLength(2);
  });

  it('[section:omy0eneq] no path-prefix match: the implementations directory seen through another root, another event, or a root without that kind invalidates nothing', () => {
    // The old match by the directory's path prefix is gone.
    expect(implementationInvalidationFor({ kind: 'file:changed', rootId: 'sources', path: '.claude4spec/implementations/a.json' } as never)).toEqual([]);
    expect(implementationInvalidationFor({ kind: 'file:changed', path: '.claude4spec/implementations/a.json' } as never)).toEqual([]);
    expect(implementationInvalidationFor({ kind: 'file:changed', rootId: 'pages', path: 'a.md' } as never)).toEqual([]);
    expect(implementationInvalidationFor({ kind: 'briefs:changed', rootId: IMPLEMENTATIONS_ROOT_ID, path: 'a.json' } as never)).toEqual([]);
    expect(implementationInvalidationFor({ kind: 'file:changed' })).toEqual([]);
    // Without `code-write` the registry holds no root of that kind under the id.
    setProjectRegistry([], ['code-root']);
    expect(implementationInvalidationFor({ kind: 'file:changed', rootId: IMPLEMENTATIONS_ROOT_ID, path: 'a.json' } as never)).toEqual([]);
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
