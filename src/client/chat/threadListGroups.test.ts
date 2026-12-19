/**
 * Order and artifact groups of the conversations list (M53 `rnubecji`):
 * rows by `listedAt` descending, every top-level row in its artifact's group
 * or in „No plan”, families of delegated rows under their caller, one group
 * across loaded pages. No date groups.
 */
import { describe, expect, it } from 'vitest';
import type { ChatThreadMeta } from '../../shared/entities.js';
import { groupThreadList, orderThreadRows, threadArtifact, type ThreadListGroup } from './threadListGroups.js';

function row(id: string, listedAt: string, over: Partial<ChatThreadMeta> = {}): ChatThreadMeta {
  return {
    id,
    title: id,
    kind: 'agent',
    lastSessionId: null,
    isLive: false,
    initialArchitectureConfig: null,
    currentTodoItems: null,
    planMode: false,
    planPosture: 'tracks',
    usage: null,
    contextSize: null,
    planPath: null,
    hasSystemPrompt: true,
    contextType: 'chat',
    briefPath: null,
    patchPath: null,
    parentThreadId: null,
    spawnedByToolUseId: null,
    delegatedBy: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: listedAt,
    listedAt,
    awaitingInput: false,
    hasUnread: false,
    messageCount: 2,
    ...over,
  } as ChatThreadMeta;
}

const at = (hh: number) => `2026-12-11T${String(hh).padStart(2, '0')}:00:00.000Z`;
const by = (callerId: string, project = 'proj') => `ws/${project}/${callerId}`;
const local = { isLocalProject: (p: string) => p === 'proj' };

/** `key: caller{delegated,…} caller …` per group, with the count. */
const shape = (groups: ThreadListGroup[]) =>
  groups.map(
    (g) =>
      `${g.key}(${g.count}): ${g.families
        .map((f) => (f.delegated.length ? `${f.caller.thread.id}{${f.delegated.map((d) => d.thread.id).join(',')}}` : f.caller.thread.id))
        .join(' ')}`,
  );

describe('threadArtifact', () => {
  it('takes the patch, else the brief, else the plan', () => {
    expect(threadArtifact({ patchPath: 'p.md', briefPath: 'b.md', planPath: 'x.md' })).toEqual({ kind: 'patch', path: 'p.md' });
    expect(threadArtifact({ patchPath: null, briefPath: 'b.md', planPath: 'x.md' })).toEqual({ kind: 'brief', path: 'b.md' });
    expect(threadArtifact({ patchPath: null, briefPath: null, planPath: 'x.md' })).toEqual({ kind: 'plan', path: 'x.md' });
    expect(threadArtifact({ patchPath: null, briefPath: null, planPath: null })).toBeNull();
  });
});

describe('orderThreadRows', () => {
  it('orders by listedAt descending, not updatedAt, and keeps the server order on ties', () => {
    const rows = [
      row('a', at(10), { updatedAt: at(23) }),
      row('b', at(12)),
      row('c', at(12)),
      row('d', '2026-12-10 23:30:00'),
    ];
    expect(orderThreadRows(rows).map((t) => t.id)).toEqual(['b', 'c', 'a', 'd']);
  });

  it('dedupes by id (first occurrence) and drops child threads', () => {
    const rows = [row('a', at(12)), row('b', at(11)), row('a', at(9)), row('kid', at(13), { parentThreadId: 'wf' })];
    expect(orderThreadRows(rows).map((t) => [t.id, t.listedAt])).toEqual([
      ['a', at(12)],
      ['b', at(11)],
    ]);
  });

  it('a working thread keeps its place: only listedAt moves a row', () => {
    const rows = [row('a', at(12)), row('b', at(11), { isLive: true, updatedAt: at(23) })];
    expect(orderThreadRows(rows).map((t) => t.id)).toEqual(['a', 'b']);
  });
});

describe('groupThreadList: artifact groups', () => {
  it('puts every top-level row in its artifact group, also a single one, and rows without one in No plan', () => {
    const groups = groupThreadList([
      row('a', at(14), { planPath: 'p.md' }),
      row('b', at(13)),
      row('c', at(12), { briefPath: 'b.md' }),
      row('d', at(11)),
    ]);
    expect(shape(groups)).toEqual(['plan:p.md(1): a', 'none(2): b d', 'brief:b.md(1): c']);
    expect(groups[1]!.artifact).toBeNull();
    expect(groups[0]!.artifact).toEqual({ kind: 'plan', path: 'p.md' });
  });

  it('a group stands at the place of its newest row and holds its rows by listedAt', () => {
    const groups = groupThreadList([
      row('a', at(14)),
      row('b', at(13), { briefPath: 'b.md' }),
      row('c', at(12)),
      row('d', at(11), { briefPath: 'b.md' }),
    ]);
    expect(shape(groups)).toEqual(['none(2): a c', 'brief:b.md(2): b d']);
  });

  it('a thread with a brief and an attached plan joins the brief group', () => {
    const groups = groupThreadList([
      row('a', at(12), { briefPath: 'b.md', planPath: 'p.md' }),
      row('b', at(11), { planPath: 'p.md' }),
    ]);
    expect(shape(groups)).toEqual(['brief:b.md(1): a', 'plan:p.md(1): b']);
    expect(groups[0]!.families[0]!.caller.foreignArtifact).toBeNull();
  });

  it('keeps the same path of different kinds apart', () => {
    const groups = groupThreadList([row('a', at(12), { planPath: 'x.md' }), row('b', at(11), { patchPath: 'x.md' })]);
    expect(shape(groups)).toEqual(['plan:x.md(1): a', 'patch:x.md(1): b']);
  });

  it('a row of a later page joins the group of an earlier page, with one group', () => {
    const page1 = [row('a', at(14), { patchPath: 'patches/x.md' }), row('b', at(13)), row('c', at(12), { patchPath: 'patches/x.md' })];
    const page2 = [row('d', at(9)), row('e', at(8), { patchPath: 'patches/x.md' })];
    expect(shape(groupThreadList(page1))).toEqual(['patch:patches/x.md(2): a c', 'none(1): b']);
    expect(shape(groupThreadList([...page1, ...page2]))).toEqual(['patch:patches/x.md(3): a c e', 'none(2): b d']);
  });

  it('the same row on two pages after a refetch shift stands once', () => {
    const page1 = [row('a', at(14)), row('b', at(13))];
    const page2 = [row('b', at(13)), row('c', at(12))];
    expect(shape(groupThreadList([...page1, ...page2]))).toEqual(['none(3): a b c']);
  });
});

describe('groupThreadList: families of delegated threads', () => {
  it('a delegated row stands under its caller, one level deeper, and counts in the group', () => {
    const groups = groupThreadList(
      [row('caller', at(14), { planPath: 'p.md' }), row('x', at(13)), row('del', at(12), { delegatedBy: by('caller') })],
      local,
    );
    expect(shape(groups)).toEqual(['plan:p.md(2): caller{del}', 'none(1): x']);
    const family = groups[0]!.families[0]!;
    expect(family.caller.nested).toBe(false);
    expect(family.delegated[0]!.nested).toBe(true);
  });

  it('the family stands at the place of its newest member, also when the delegated row rested later', () => {
    const groups = groupThreadList(
      [
        row('del', at(15), { delegatedBy: by('caller') }),
        row('x', at(14), { planPath: 'p.md' }),
        row('caller', at(10), { planPath: 'p.md' }),
      ],
      local,
    );
    expect(shape(groups)).toEqual(['plan:p.md(3): caller{del} x']);
  });

  it('the family stays in the caller group even when the delegated row has another artifact, which it shows', () => {
    const groups = groupThreadList(
      [
        row('del', at(15), { delegatedBy: by('caller'), briefPath: 'b.md' }),
        row('y', at(14), { briefPath: 'b.md' }),
        row('caller', at(10)),
      ],
      local,
    );
    expect(shape(groups)).toEqual(['none(2): caller{del}', 'brief:b.md(1): y']);
    expect(groups[0]!.families[0]!.delegated[0]!.foreignArtifact).toEqual({ kind: 'brief', path: 'b.md' });
    expect(groups[1]!.families[0]!.caller.foreignArtifact).toBeNull();
  });

  it('delegated rows under one caller stand by listedAt descending', () => {
    const groups = groupThreadList(
      [
        row('caller', at(15)),
        row('d2', at(13), { delegatedBy: by('caller') }),
        row('d1', at(14), { delegatedBy: by('caller') }),
      ],
      local,
    );
    expect(shape(groups)).toEqual(['none(3): caller{d1,d2}']);
  });

  it('a delegated row with no caller on the list is top-level in its own group', () => {
    const groups = groupThreadList(
      [
        row('gone', at(14), { delegatedBy: by('deleted-thread'), planPath: 'p.md' }),
        row('foreign', at(13), { delegatedBy: by('caller', 'other') }),
        row('caller', at(12), { planPath: 'p.md' }),
      ],
      local,
    );
    // `foreign` names a thread with the id `caller`, but in another project.
    expect(shape(groups)).toEqual(['plan:p.md(2): gone caller', 'none(1): foreign']);
    expect(groups[0]!.families[0]!.caller.nested).toBe(false);
  });

  it('a caller from a newly loaded page takes its delegated row under it', () => {
    const page1 = [row('a', at(15)), row('del', at(14), { delegatedBy: by('caller'), patchPath: 'x.md' })];
    expect(shape(groupThreadList(page1, local))).toEqual(['none(1): a', 'patch:x.md(1): del']);
    const page2 = [row('caller', at(9), { planPath: 'p.md' })];
    const groups = groupThreadList([...page1, ...page2], local);
    expect(shape(groups)).toEqual(['none(1): a', 'plan:p.md(2): caller{del}']);
  });

  it('nests one level only and ignores an unparsable marker', () => {
    const groups = groupThreadList(
      [
        row('top', at(15)),
        row('mid', at(14), { delegatedBy: by('top') }),
        row('low', at(13), { delegatedBy: by('mid') }),
        row('bad', at(12), { delegatedBy: 'not-a-marker' }),
      ],
      local,
    );
    expect(shape(groups)).toEqual(['none(4): top{mid} low bad']);
  });

  it('in a delegation chain a top-level caller takes its delegated row, whatever its own marker', () => {
    const groups = groupThreadList(
      [
        row('top', at(15)),
        row('mid', at(14), { delegatedBy: by('top') }),
        row('low', at(13), { delegatedBy: by('mid') }),
        row('leaf', at(12), { delegatedBy: by('low') }),
      ],
      local,
    );
    expect(shape(groups)).toEqual(['none(4): top{mid} low{leaf}']);
  });

  it('a delegation cycle does not loop and nests one way only', () => {
    const groups = groupThreadList(
      [row('a', at(15), { delegatedBy: by('b') }), row('b', at(14), { delegatedBy: by('a') })],
      local,
    );
    expect(shape(groups)).toEqual(['none(2): a{b}']);
    const cycle3 = groupThreadList(
      [
        row('a', at(15), { delegatedBy: by('c') }),
        row('b', at(14), { delegatedBy: by('a') }),
        row('c', at(13), { delegatedBy: by('b') }),
      ],
      local,
    );
    expect(shape(cycle3)).toEqual(['none(3): a{b} c']);
  });
});
