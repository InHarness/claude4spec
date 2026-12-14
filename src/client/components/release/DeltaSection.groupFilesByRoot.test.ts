/**
 * 2.1.169 (ui-view `release-detail`, section Files) — `groupFilesByRoot`: the
 * delta's `files` dimension grouped by `rootId`, one group per root with at
 * least one changed file, labelled with the root's `name` from the current
 * registry and ordered as the registry orders its roots (user roots, then the
 * code-source roots). A root the registry does not hold keeps its group,
 * labelled with its id, after the registry's roots.
 */
import { describe, expect, it, vi } from 'vitest';
import type { RawDeltaFileChange } from '../../../shared/entities.js';

vi.mock('../../core/plugin-host/host.js', () => ({
  clientPluginHost: { listAvailable: () => [], getAvailable: () => undefined, listEntities: () => [] },
}));
vi.mock('./EntityDiffCard.js', () => ({ EntityDiffCard: () => null }));
vi.mock('./PageDiffCard.js', () => ({ PageDiffCard: () => null }));
vi.mock('./FileDiffCard.js', () => ({ FileDiffCard: () => null }));

import { groupFilesByRoot } from './DeltaSection.js';

const file = (rootId: string, path: string): RawDeltaFileChange =>
  ({ rootId, path, op: 'update' }) as RawDeltaFileChange;

/** User roots first (`roots[]` order), then the code-source roots — the registry's order. */
const registry = [
  { id: 'lib', name: 'Library' },
  { id: 'app', name: 'App' },
  { id: 'briefs', name: 'Briefs' },
];

const shape = (groups: ReturnType<typeof groupFilesByRoot>) =>
  groups.map((g) => ({ rootId: g.rootId, name: g.name, paths: g.changes.map((c) => c.path) }));

describe('groupFilesByRoot (release-detail, Files section)', () => {
  it("orders the groups by the registry, not by the delta's entry order; a group keeps its entries' order", () => {
    const changes = [
      file('briefs', 'b1.md'),
      file('app', 'src/a.ts'),
      file('lib', 'index.ts'),
      file('app', 'src/b.ts'),
    ];
    expect(shape(groupFilesByRoot(changes, registry))).toEqual([
      { rootId: 'lib', name: 'Library', paths: ['index.ts'] },
      { rootId: 'app', name: 'App', paths: ['src/a.ts', 'src/b.ts'] },
      { rootId: 'briefs', name: 'Briefs', paths: ['b1.md'] },
    ]);
  });

  it('a root without a changed file gives no group', () => {
    const groups = groupFilesByRoot([file('app', 'x.ts')], registry);
    expect(groups.map((g) => g.rootId)).toEqual(['app']);
    expect(groupFilesByRoot([], registry)).toEqual([]);
  });

  it('a rootId the registry does not hold is labelled with its id, after the registry roots', () => {
    const changes = [file('old-name', 'gone.ts'), file('app', 'a.ts'), file('removed', 'r.ts')];
    expect(shape(groupFilesByRoot(changes, registry))).toEqual([
      { rootId: 'app', name: 'App', paths: ['a.ts'] },
      { rootId: 'old-name', name: 'old-name', paths: ['gone.ts'] },
      { rootId: 'removed', name: 'removed', paths: ['r.ts'] },
    ]);
  });

  it('without a registry (config not read yet) every group is labelled with its id, in delta order', () => {
    const changes = [file('app', 'a.ts'), file('lib', 'l.ts'), file('app', 'b.ts')];
    expect(shape(groupFilesByRoot(changes, []))).toEqual([
      { rootId: 'app', name: 'app', paths: ['a.ts', 'b.ts'] },
      { rootId: 'lib', name: 'lib', paths: ['l.ts'] },
    ]);
  });

  it('a duplicated id in the registry gives one group', () => {
    const dup = [
      { id: 'app', name: 'App' },
      { id: 'app', name: 'App again' },
    ];
    expect(shape(groupFilesByRoot([file('app', 'a.ts')], dup))).toEqual([
      { rootId: 'app', name: 'App', paths: ['a.ts'] },
    ]);
  });
});
