/**
 * 2.1.193 (M17 `t7d0uj8j`, spec-operation `release-diff`) — the line
 * projection of an entity with `op: 'update'` and the `entityView` switch.
 */
import { describe, expect, it } from 'vitest';
import type { RawDelta, SpecSnapshot } from '../../../shared/entities.js';
import { DEFAULT_BUDGET_CHARS } from '../../discovery/budget.js';
import { cutHunkAtLine, entityHunks, serializeEntityLines } from './entity-hunks.js';
import { projectLineDiffToInlineTags, projectReleaseDiff } from './projection.js';
import type { IncludeFilter, MCPEntityDelta } from './types.js';

const ENTITIES: { include: IncludeFilter[] } = { include: ['entities'] };

function release(id: number, name: string): SpecSnapshot['release'] {
  return { id, name, description: '', createdBy: 'agent', createdAt: '2026-12-15T00:00:00.000Z' };
}

/** A delta of `update` entities, one per pair of states. */
function updates(
  pairs: Array<{ slug: string; before: Record<string, unknown>; after: Record<string, unknown> }>,
  rejected?: string,
): { raw: RawDelta; from: SpecSnapshot; to: SpecSnapshot } {
  const raw = {
    from: { id: 1, name: 'v1' },
    to: { id: 2, name: 'v2' },
    entities: pairs.map((p) => ({
      type: 'dto',
      slug: p.slug,
      op: 'updated' as const,
      changes: [],
      ...(p.slug === rejected ? { rejected: { fromVersion: 1, toVersion: 2, reason: 'refused' } } : {}),
    })),
    pages: [],
    files: [],
  } as unknown as RawDelta;
  const side = (id: number, name: string, key: 'before' | 'after'): SpecSnapshot => ({
    release: release(id, name),
    serializer_versions: {},
    entities: pairs.map((p) => ({ type: 'dto', slug: p.slug, op: 'update' as const, data: p[key] })),
    pages: [],
  });
  return { raw, from: side(1, 'v1', 'before'), to: side(2, 'v2', 'after') };
}

const render = projectLineDiffToInlineTags;

describe('serializeEntityLines', () => {
  it('is the 2-space JSON of the state with sorted keys, each scalar on one line', () => {
    const lines = serializeEntityLines({ b: 'x\ny', a: [1, { c: true }] });
    expect(lines.map((l) => l.text).join('\n')).toBe(JSON.stringify({ a: [1, { c: true }], b: 'x\ny' }, null, 2));
  });

  it('pairs each line with its value path; a closing line carries the container it closes', () => {
    const lines = serializeEntityLines({ fields: [{ type: 'string' }] });
    expect(lines.map((l) => l.path)).toEqual(['', 'fields', 'fields[0]', 'fields[0].type', 'fields[0]', 'fields', '']);
  });
});

describe('entityHunks', () => {
  it('[ac:ac-hunk-encji-op-update-niesie-do-3-lini] carries up to 3 lines of context before the first change', () => {
    const before = Object.fromEntries('abcdefgh'.split('').map((k) => [k, k]));
    const after = { ...before, g: 'G' };
    const [hunk] = entityHunks(before, after, render);
    const lines = hunk!.content.split('\n');
    expect(lines.slice(0, 3)).toEqual(['  "d": "d",', '  "e": "e",', '  "f": "f",']);
    expect(lines[3]).toBe('<before_change>  "g": "g",</before_change>');
  });

  it('[ac:ac-kazdy-hunk-encji-op-update-niesie-pat] every hunk carries the path of the field around its first change', () => {
    const before = { fields: [{ name: 'id', type: 'string' }], title: 'T' };
    const after = { fields: [{ name: 'id', type: 'number' }], title: 'T' };
    expect(entityHunks(before, after, render).map((h) => h.path)).toEqual(['fields[0].type']);
  });

  it('[ac:ac-dwie-zmiany-encji-ktorych-3-liniowe-k] two changes whose contexts touch come back in one hunk', () => {
    const keys = 'abcdefghijklmnop'.split('');
    const before = Object.fromEntries(keys.map((k) => [k, k]));
    const touching = { ...before, b: 'B', i: 'I' }; // 6 unchanged lines between
    expect(entityHunks(before, touching, render)).toHaveLength(1);
    const apart = { ...before, b: 'B', j: 'J' }; // 7 unchanged lines between
    expect(entityHunks(before, apart, render)).toHaveLength(2);
  });

  it('[ac:ac-literalny-tag-before-change-w-wartosc] a literal change tag in a value comes back escaped as XML entities', () => {
    const [hunk] = entityHunks({ note: 'a' }, { note: 'x <before_change> y' }, render);
    expect(hunk!.content).toContain('&lt;before_change&gt;');
    expect(hunk!.content.match(/<before_change>/g)).toHaveLength(1);
  });

  it('leaves the systemManaged fields out: a stamp-only change has no hunks', () => {
    const before = { name: 'A', createdAt: '2026-01-01', updatedAt: '2026-01-01' };
    expect(entityHunks(before, { ...before, updatedAt: '2026-12-15' }, render)).toEqual([]);
  });
});

describe('cutHunkAtLine', () => {
  it('[ac:ac-uciety-hunk-ma-domkniete-tagi-before] cuts at a line boundary and closes the open change tag', () => {
    const content = `ctx\n<after_change>${Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n')}</after_change>`;
    const cut = cutHunkAtLine({ path: 'p', content }, 60);
    expect(content.startsWith(cut.content.replace(/<\/after_change>$/, ''))).toBe(true);
    expect(cut.content.endsWith('</after_change>')).toBe(true);
    expect(cut.content.length).toBeLessThan(content.length);
  });
});

describe('projectReleaseDiff — entityView', () => {
  const pair = { slug: 'd1', before: { name: 'D', type: 'a' }, after: { name: 'D', type: 'b' } };

  it('[ac:ac-release-diff-bez-entityview-zwraca-dl] [ac:ac-release-diff-bez-entityview-nie-zwrac] without entityView an update carries hunks and no before/after', () => {
    const { raw, from, to } = updates([pair]);
    const [e] = projectReleaseDiff(raw, from, to, ENTITIES).entities as MCPEntityDelta[];
    expect(e!.hunks?.length).toBe(1);
    expect(e!.before).toBeUndefined();
    expect(e!.after).toBeUndefined();
  });

  it("[ac:ac-release-diff-z-entityview-full-zwraca] entityView: 'full' carries both full states", () => {
    const { raw, from, to } = updates([pair]);
    const [e] = projectReleaseDiff(raw, from, to, ENTITIES, { entityView: 'full' }).entities as MCPEntityDelta[];
    expect(e!.before).toEqual(pair.before);
    expect(e!.after).toEqual(pair.after);
    expect(e!.hunks).toBeUndefined();
  });

  it('[ac:ac-encja-rozniaca-sie-od-poprzedniego-st] an update differing only in systemManaged fields is not in entities[] in either view', () => {
    const stamp = { slug: 's1', before: { name: 'S', updatedAt: '1' }, after: { name: 'S', updatedAt: '2' } };
    for (const entityView of ['changes', 'full'] as const) {
      const { raw, from, to } = updates([stamp]);
      const out = projectReleaseDiff(raw, from, to, ENTITIES, { entityView });
      expect(out.entities).toEqual([]);
      expect(out.total!.entities).toBe(0);
    }
    const { raw, from, to } = updates([stamp]);
    expect(projectReleaseDiff(raw, from, to, ENTITIES, { summaryOnly: true }).total!.entities).toBe(0);
  });

  it('[ac:ac-wiersz-rejected-encji-op-update-niesi] a rejected update carries before and after in the changes view', () => {
    const { raw, from, to } = updates([pair], 'd1');
    const [e] = projectReleaseDiff(raw, from, to, ENTITIES).entities as MCPEntityDelta[];
    expect(e!.before).toEqual(pair.before);
    expect(e!.after).toEqual(pair.after);
    expect(e!.hunks).toBeUndefined();
  });

  it('[ac:ac-entityview-przy-summaryonly-true-nie] entityView does not change the light map', () => {
    const { raw, from, to } = updates([pair]);
    const changes = projectReleaseDiff(raw, from, to, ENTITIES, { summaryOnly: true });
    const full = projectReleaseDiff(raw, from, to, ENTITIES, { summaryOnly: true, entityView: 'full' });
    expect(full).toEqual(changes);
  });

  it('[ac:ac-encja-op-update-ktorej-oba-stany-raze] a big entity with a small change comes back with all its hunks, untruncated', () => {
    // Each state alone is past the budget, spread over many fields; one changes.
    const fields = Object.fromEntries(
      Array.from({ length: 600 }, (_, i) => [`f${String(i).padStart(3, '0')}`, 'z'.repeat(100)]),
    );
    const big = { slug: 'big', before: { ...fields, type: 'a' }, after: { ...fields, type: 'b' } };
    expect(JSON.stringify(big.before).length).toBeGreaterThan(DEFAULT_BUDGET_CHARS);
    const { raw, from, to } = updates([big]);
    const out = projectReleaseDiff(raw, from, to, ENTITIES);
    const [e] = out.entities as MCPEntityDelta[];
    expect(e!.truncated).toBeUndefined();
    expect(e!.hunks).toHaveLength(1);
    expect(out.truncationHint).toBeUndefined();
  });

  it('[ac:ac-w-widoku-changes-hunki-encji-ponad-bu] [ac:ac-encja-z-ucieta-lista-hunks-ma-truncat] hunks past the budget fall from the end of the list', () => {
    const value = 'v'.repeat(Math.floor(DEFAULT_BUDGET_CHARS / 6));
    const keys = Array.from({ length: 10 }, (_, i) => `k${String(i).padStart(2, '0')}`);
    // Every key sits 8 lines apart from the next changed one: one hunk per change.
    const before: Record<string, string> = {};
    const after: Record<string, string> = {};
    for (const k of keys) {
      before[k] = `${value}-old`;
      after[k] = `${value}-new`;
      for (let j = 0; j < 8; j++) before[`${k}_${j}`] = after[`${k}_${j}`] = 'same';
    }
    const { raw, from, to } = updates([{ slug: 'many', before, after }]);
    const [e] = projectReleaseDiff(raw, from, to, ENTITIES).entities as MCPEntityDelta[];
    expect(e!.truncated).toBe(true);
    expect(e!.hunks!.length).toBeGreaterThan(0);
    expect(e!.hunks!.length).toBeLessThan(keys.length);
    expect(e!.hunks!.map((h) => h.path)).toEqual(keys.slice(0, e!.hunks!.length));
  });

  it('[ac:ac-pojedynczy-hunk-ponad-budzet-odpowied] [ac:ac-gwarancja-pierwszej-pozycji-w-release] a single hunk over the budget comes back cut at a line boundary, and the hint names the floor', () => {
    const lines = Array.from({ length: 4000 }, (_, i) => `item ${i} ${'q'.repeat(40)}`);
    const { raw, from, to } = updates([{ slug: 'huge', before: { list: [] }, after: { list: lines } }]);
    const out = projectReleaseDiff(raw, from, to, ENTITIES);
    const [e] = out.entities as MCPEntityDelta[];
    expect(e!.truncated).toBe(true);
    expect(e!.hunks).toHaveLength(1);
    const content = e!.hunks![0]!.content;
    expect(content.endsWith('</after_change>')).toBe(true);
    expect(content.length).toBeLessThan(lines.join('\n').length);
    expect(out.truncationHint).toContain("entityView: 'full'");
    expect(out.truncationHint).toContain("entityTypes: ['dto'], slugs: ['huge']");
  });

  it("[ac:ac-w-widoku-entityview-full-pierwsza-enc] in the full view the first entity over the budget comes back whole", () => {
    const blob = 'z'.repeat(DEFAULT_BUDGET_CHARS * 2);
    const big = { slug: 'big', before: { blob, type: 'a' }, after: { blob, type: 'b' } };
    const { raw, from, to } = updates([big, { ...pair, slug: 'd2' }]);
    const [first, second] = projectReleaseDiff(raw, from, to, ENTITIES, { entityView: 'full' }).entities as MCPEntityDelta[];
    expect(first!.truncated).toBeUndefined();
    expect(first!.before).toEqual(big.before);
    expect(second!.truncated).toBe(true);
    expect(second!.before).toBeUndefined();
  });
});
