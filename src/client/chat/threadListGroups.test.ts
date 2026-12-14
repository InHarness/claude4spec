/**
 * Date and artifact groups of the thread list (M53 `rnubecji`). Date groups
 * are counted from `listedAt` in the browser's time zone: a stamp just after
 * local midnight must land in „Today”, not „Yesterday”.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatThreadMeta } from '../../shared/entities.js';
import { groupThreadsByArtifact, groupThreadsByDate, threadArtifact, threadDateGroup } from './threadListGroups.js';

describe('threadDateGroup in TZ=Europe/Warsaw', () => {
  let previous: string | undefined;
  beforeAll(() => {
    previous = process.env.TZ;
    process.env.TZ = 'Europe/Warsaw';
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });

  // 2026-12-11 10:00 in Warsaw (UTC+1).
  const now = () => new Date(Date.UTC(2026, 11, 11, 9, 0, 0));

  it('puts a SQLite stamp from 00:30 local today (23:30 UTC yesterday) in Today', () => {
    expect(threadDateGroup('2026-12-10 23:30:00', now())).toBe('Today');
  });

  it('puts the same instant as zoned ISO in Today', () => {
    expect(threadDateGroup('2026-12-10T23:30:00Z', now())).toBe('Today');
  });

  it('puts a stamp from 23:30 local yesterday in Yesterday', () => {
    expect(threadDateGroup('2026-12-10T22:30:00.000Z', now())).toBe('Yesterday');
  });

  it('falls back to Older for an unparsable stamp', () => {
    expect(threadDateGroup('nonsense', now())).toBe('Older');
    expect(threadDateGroup('', now())).toBe('Older');
  });
});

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
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: listedAt,
    listedAt,
    awaitingInput: false,
    hasUnread: false,
    messageCount: 2,
    ...over,
  } as ChatThreadMeta;
}

const NOW = new Date('2026-12-11T15:00:00.000Z');
const at = (hh: number) => `2026-12-11T${String(hh).padStart(2, '0')}:00:00.000Z`;
const shape = (items: ReturnType<typeof groupThreadsByArtifact>) =>
  items.map((i) => (i.type === 'row' ? i.thread.id : `${i.artifact.kind}:${i.artifact.path}[${i.threads.map((t) => t.id).join(',')}]`));

describe('threadArtifact', () => {
  it('[ac:ac-watek-z-briefem-i-przylaczonym-planem] takes the patch, else the brief, else the plan', () => {
    expect(threadArtifact({ patchPath: 'p.md', briefPath: 'b.md', planPath: 'x.md' })).toEqual({ kind: 'patch', path: 'p.md' });
    expect(threadArtifact({ patchPath: null, briefPath: 'b.md', planPath: 'x.md' })).toEqual({ kind: 'brief', path: 'b.md' });
    expect(threadArtifact({ patchPath: null, briefPath: null, planPath: 'x.md' })).toEqual({ kind: 'plan', path: 'x.md' });
    expect(threadArtifact({ patchPath: null, briefPath: null, planPath: null })).toBeNull();
  });
});

describe('groupThreadsByArtifact', () => {
  it('[ac:ac-dwa-watki-jednego-planu-w-tej-samej-g] two threads of one plan in a date group stand under one plan group', () => {
    const items = groupThreadsByArtifact([
      row('a', at(12), { planPath: 'dir/plan-x.md' }),
      row('b', at(11)),
      row('c', at(10), { planPath: 'dir/plan-x.md' }),
    ]);
    expect(shape(items)).toEqual(['plan:dir/plan-x.md[a,c]', 'b']);
  });

  it('[ac:ac-podnaglowek-grupy-artefaktu-stoi-w-mi] the group stands at the place of its newest row', () => {
    const items = groupThreadsByArtifact([
      row('a', at(14)),
      row('b', at(13), { briefPath: 'b.md' }),
      row('c', at(12)),
      row('d', at(11), { briefPath: 'b.md' }),
    ]);
    expect(shape(items)).toEqual(['a', 'brief:b.md[b,d]', 'c']);
  });

  it('[ac:ac-watek-ktory-jako-jedyny-w-grupie-dat] a single row of an artifact stays a plain row', () => {
    const items = groupThreadsByArtifact([row('a', at(12), { planPath: 'p.md' }), row('b', at(11), { planPath: 'q.md' })]);
    expect(shape(items)).toEqual(['a', 'b']);
  });

  it('[ac:ac-watek-z-briefem-i-przylaczonym-planem] a thread with a brief and an attached plan joins the brief group, not the plan group', () => {
    const items = groupThreadsByArtifact([
      row('a', at(12), { briefPath: 'b.md', planPath: 'p.md' }),
      row('b', at(11), { briefPath: 'b.md' }),
      row('c', at(10), { planPath: 'p.md' }),
    ]);
    expect(shape(items)).toEqual(['brief:b.md[a,b]', 'c']);
  });

  it('keeps the same path of different kinds apart', () => {
    const items = groupThreadsByArtifact([
      row('a', at(12), { planPath: 'x.md' }),
      row('b', at(11), { patchPath: 'x.md' }),
    ]);
    expect(shape(items)).toEqual(['a', 'b']);
  });
});

describe('groupThreadsByDate', () => {
  it('[ac:ac-wiersze-listy-watkow-sa-pogrupowane-p] groups by listedAt, not updatedAt', () => {
    const groups = groupThreadsByDate(
      [
        row('a', at(12), { updatedAt: '2026-11-01T10:00:00.000Z' }),
        row('b', '2026-12-10T12:00:00.000Z', { updatedAt: at(14) }),
      ],
      NOW,
    );
    expect(groups.map((g) => [g.label, g.threads.map((t) => t.id)])).toEqual([
      ['Today', ['a']],
      ['Yesterday', ['b']],
    ]);
  });

  it('does not group one artifact across date groups', () => {
    const groups = groupThreadsByDate(
      [row('a', at(12), { planPath: 'p.md' }), row('b', '2026-12-10T12:00:00.000Z', { planPath: 'p.md' })],
      NOW,
    );
    expect(groups.map((g) => shape(g.items))).toEqual([['a'], ['b']]);
  });

  it('[ac:ac-wiersz-doladowanej-strony-nalezacy-do] a row of a later page joins the artifact group of an earlier page, with one group', () => {
    const page1 = [row('a', at(14), { patchPath: 'patches/x.md' }), row('b', at(13)), row('c', at(12), { patchPath: 'patches/x.md' })];
    const page2 = [row('d', at(9)), row('e', at(8), { patchPath: 'patches/x.md' })];
    expect(shape(groupThreadsByDate(page1, NOW)[0]!.items)).toEqual(['patch:patches/x.md[a,c]', 'b']);
    const groups = groupThreadsByDate([...page1, ...page2], NOW);
    expect(groups).toHaveLength(1);
    expect(shape(groups[0]!.items)).toEqual(['patch:patches/x.md[a,c,e]', 'b', 'd']);
  });
});
