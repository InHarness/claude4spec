import { describe, it, expect } from 'vitest';
import { DEFAULT_PAGE_LIMIT, projectReleaseDiff, projectSpecSnapshot } from './projection.js';
import { resolvePagination } from './index.js';
import { DomainError } from '../../services/tags.js';
import type { RawDelta, FileDiff, SpecSnapshot } from '../../../shared/entities.js';
import type { IncludeFilter, MCPEntityDelta, MCPPageDelta, MCPPageDeltaLight } from './types.js';
import { DEFAULT_BUDGET_CHARS } from '../../discovery/budget.js';

// ── Fixture: a release snapshot with N entities and M pages (all op:create) ──
function snapshot(entityCount: number, pageCount: number): SpecSnapshot {
  return {
    release: {
      id: 7,
      name: 'v1.2.3',
      description: 'test release',
      createdBy: 'agent',
      createdAt: '2026-06-19T00:00:00.000Z',
    },
    serializer_versions: {},
    entities: Array.from({ length: entityCount }, (_, i) => ({
      type: i % 2 === 0 ? 'endpoint' : 'dto',
      slug: `e${i}`,
      op: 'create' as const,
      data: { name: `Entity ${i}` },
    })),
    pages: Array.from({ length: pageCount }, (_, i) => ({
      path: `pages/p${i}.md`,
      op: 'create' as const,
      data: {},
    })),
  };
}

const ALL_INCLUDE = { include: ['pages', 'entities'] as const };

describe('projectSpecSnapshot — pagination (0.1.70)', () => {
  it('defaults to a 5-item window and reports the full count in total', () => {
    const out = projectSpecSnapshot(snapshot(8, 6), { include: ['pages', 'entities'] });
    expect(out.entities).toHaveLength(DEFAULT_PAGE_LIMIT);
    expect(out.pages).toHaveLength(DEFAULT_PAGE_LIMIT);
    expect(out.total).toEqual({ entities: 8, pages: 6 });
    // newest-first ordering preserved: window starts at the first item
    expect(out.entities?.[0]?.slug).toBe('e0');
  });

  it('offset windows into each list independently', () => {
    const out = projectSpecSnapshot(snapshot(8, 6), { include: ['pages', 'entities'] }, { limit: 3, offset: 3 });
    expect(out.entities?.map((e) => e.slug)).toEqual(['e3', 'e4', 'e5']);
    expect(out.pages?.map((p) => p.path)).toEqual(['pages/p3.md', 'pages/p4.md', 'pages/p5.md']);
    expect(out.total).toEqual({ entities: 8, pages: 6 });
  });

  it('limit larger than the list returns everything (no upper bound)', () => {
    const out = projectSpecSnapshot(snapshot(3, 2), { include: ['pages', 'entities'] }, { limit: 1000, offset: 0 });
    expect(out.entities).toHaveLength(3);
    expect(out.pages).toHaveLength(2);
  });

  it("include: ['entities'] omits the pages key and total.pages", () => {
    const out = projectSpecSnapshot(snapshot(8, 6), { include: ['entities'] });
    expect(out.entities).toBeDefined();
    expect(out.pages).toBeUndefined();
    expect(out.total).toEqual({ entities: 8 });
    expect(out.total.pages).toBeUndefined();
  });

  it("include: ['pages'] omits the entities key and total.entities", () => {
    const out = projectSpecSnapshot(snapshot(8, 6), { include: ['pages'] });
    expect(out.pages).toBeDefined();
    expect(out.entities).toBeUndefined();
    expect(out.total).toEqual({ pages: 6 });
  });

  it('total.entities counts AFTER the entityTypes filter, BEFORE limit/offset', () => {
    // 8 entities alternate endpoint/dto → 4 endpoints
    const out = projectSpecSnapshot(snapshot(8, 0), {
      ...ALL_INCLUDE,
      include: ['entities'],
      entityTypes: ['endpoint'],
    });
    expect(out.total.entities).toBe(4);
    expect(out.entities?.every((e) => e.type === 'endpoint')).toBe(true);
  });
});

// ── Fixture: a release_diff with 4 entities (create/update/delete/create) and ──
// ── 2 pages (create/delete). from/to snapshots carry the before/after data.   ──
function emptyPage(path: string, op: FileDiff['op'], rootId = 'pages'): FileDiff {
  return {
    rootId,
    path,
    op,
    added_sections: [],
    removed_sections: [],
    modified_sections: [],
    moved_sections: [],
    frontmatter_diff: null,
    xml_refs_diff: null,
  };
}

function diffFixture(): { raw: RawDelta; from: SpecSnapshot; to: SpecSnapshot } {
  const release = (id: number, name: string): SpecSnapshot['release'] => ({
    id,
    name,
    description: '',
    createdBy: 'agent',
    createdAt: '2026-06-19T00:00:00.000Z',
  });
  const raw: RawDelta = {
    from: { id: 1, name: 'v1' },
    to: { id: 2, name: 'v2' },
    entities: [
      { type: 'endpoint', slug: 'ep-a', op: 'created', changes: [] },
      // 0.2.31 — the entity vocabulary spells this `updated`; L3 still projects
      // it to `update`, which is the point of the two vocabularies being separate.
      { type: 'endpoint', slug: 'ep-b', op: 'updated', changes: [] },
      { type: 'dto', slug: 'dto-c', op: 'deleted', changes: [] },
      { type: 'dto', slug: 'dto-d', op: 'created', changes: [] },
    ],
    pages: [emptyPage('pages/new.md', 'created'), emptyPage('pages/gone.md', 'deleted', 'plugins')],
    files: [],
  };
  const to: SpecSnapshot = {
    release: release(2, 'v2'),
    serializer_versions: {},
    entities: [
      { type: 'endpoint', slug: 'ep-a', op: 'create', data: { name: 'Endpoint A' } },
      { type: 'endpoint', slug: 'ep-b', op: 'update', data: { name: 'Endpoint B (new)' } },
      { type: 'dto', slug: 'dto-d', op: 'create', data: { name: 'Dto D' } },
    ],
    pages: [{ path: 'pages/new.md', op: 'create', data: { content: '' } }],
  };
  const from: SpecSnapshot = {
    release: release(1, 'v1'),
    serializer_versions: {},
    entities: [
      { type: 'endpoint', slug: 'ep-b', op: 'update', data: { name: 'Endpoint B (old)' } },
      { type: 'dto', slug: 'dto-c', op: 'delete', data: { name: 'Dto C' } },
    ],
    pages: [{ path: 'pages/gone.md', op: 'delete', data: { content: '' } }],
  };
  return { raw, from, to };
}

const DIFF_INCLUDE: { include: IncludeFilter[] } = { include: ['pages', 'entities'] };

describe('projectReleaseDiff — summaryOnly + pagination (0.1.71)', () => {
  it('summaryOnly:true returns a light delta-map: identifiers + op, no before/after/content', () => {
    const { raw, from, to } = diffFixture();
    const out = projectReleaseDiff(raw, from, to, DIFF_INCLUDE, { summaryOnly: true });

    // full lists, window ignored even with a tiny limit
    expect(out.total).toEqual({ entities: 4, pages: 2 });
    const entities = out.entities as unknown as Array<Record<string, unknown>>;
    expect(entities).toHaveLength(4);
    expect(entities.map((e) => e.op)).toEqual(['create', 'update', 'delete', 'create']);
    // op:'delete' present (entity lives only in `from`)
    expect(entities.find((e) => e.slug === 'dto-c')).toMatchObject({ op: 'delete', name: 'Dto C' });
    // light = identifiers only, no heavy payload
    for (const e of entities) {
      expect(e).not.toHaveProperty('before');
      expect(e).not.toHaveProperty('after');
      expect(Object.keys(e).sort()).toEqual(['name', 'op', 'slug', 'type']);
    }
    const pages = out.pages as unknown as Array<Record<string, unknown>>;
    // 0.2.102: the page's identity is the pair (rootId, path). 2.1.5: the row
    // also carries `sections` and `size`, and no `sectionMap` without one path.
    expect(pages).toEqual([
      { rootId: 'pages', path: 'pages/new.md', op: 'create', sections: 0, size: 0 },
      { rootId: 'plugins', path: 'pages/gone.md', op: 'delete', sections: 0, size: 0 },
    ]);
  });

  it('[ac:ac-kazdy-wpis-pages-w-zwrotce-release-di] a page entry carries rootId next to path in heavy mode as in summaryOnly', () => {
    const { raw, from, to } = diffFixture();
    const heavy = projectReleaseDiff(raw, from, to, DIFF_INCLUDE, { limit: 10 });
    const light = projectReleaseDiff(raw, from, to, DIFF_INCLUDE, { summaryOnly: true });
    for (const out of [heavy, light]) {
      const ids = (out.pages as Array<{ rootId: string; path: string }>).map((p) => [p.rootId, p.path]);
      expect(ids).toEqual([
        ['pages', 'pages/new.md'],
        ['plugins', 'pages/gone.md'],
      ]);
    }
    // In the heavy entry, rootId comes first — before path.
    expect(Object.keys((heavy.pages as object[])[0]!).slice(0, 2)).toEqual(['rootId', 'path']);
  });

  it('summaryOnly:true ignores limit (the probe-map stays complete)', () => {
    const { raw, from, to } = diffFixture();
    const out = projectReleaseDiff(raw, from, to, DIFF_INCLUDE, { summaryOnly: true, limit: 1 });
    expect(out.entities).toHaveLength(4);
    expect(out.pages).toHaveLength(2);
    // Nothing degraded, so the envelope stays quiet.
    expect(out.truncationHint).toBeUndefined();
  });

  /**
   * 0.2.40 — `offset` is the ONE window control light mode honours, because it
   * is the cursor `truncationHint` points at when the identity map itself does
   * not fit. A hint telling the caller to resume from an offset the operation
   * ignored would be unfollowable.
   */
  it('summaryOnly:true honours offset as the resume cursor', () => {
    const { raw, from, to } = diffFixture();
    const out = projectReleaseDiff(raw, from, to, DIFF_INCLUDE, {
      summaryOnly: true,
      limit: 1,
      offset: 2,
    });
    expect(out.total).toEqual({ entities: 4, pages: 2 });
    expect(out.entities).toHaveLength(2); // 4 total, resumed at 2
    expect(out.pages).toHaveLength(0); // 2 total, resumed past the end
  });

  it('heavy mode windows entities[]/pages[] independently; total is the pre-window count', () => {
    const { raw, from, to } = diffFixture();
    const out = projectReleaseDiff(raw, from, to, DIFF_INCLUDE, { limit: 2, offset: 1 });
    expect(out.total).toEqual({ entities: 4, pages: 2 });

    const entities = out.entities as MCPEntityDelta[];
    expect(entities.map((e) => e.slug)).toEqual(['ep-b', 'dto-c']); // slice(1, 3)
    // heavy payload present: update carries hunks (default view), delete carries before only
    const upd = entities.find((e) => e.slug === 'ep-b')!;
    expect(upd.before).toBeUndefined();
    expect(upd.after).toBeUndefined();
    expect(upd.hunks).toEqual([
      {
        path: 'name',
        content: '{\n<before_change>  "name": "Endpoint B (old)"</before_change>\n<after_change>  "name": "Endpoint B (new)"</after_change>\n}',
      },
    ]);
    const del = entities.find((e) => e.slug === 'dto-c')!;
    expect(del.before).toEqual({ name: 'Dto C' });
    expect(del.after).toBeUndefined();

    const pages = out.pages as MCPPageDelta[];
    expect(pages.map((p) => p.path)).toEqual(['pages/gone.md']); // slice(1, 3) of 2 pages
  });

  it('offset beyond total → empty list + total still present', () => {
    const { raw, from, to } = diffFixture();
    const out = projectReleaseDiff(raw, from, to, DIFF_INCLUDE, { offset: 10 });
    expect(out.entities).toEqual([]);
    expect(out.pages).toEqual([]);
    expect(out.total).toEqual({ entities: 4, pages: 2 });
  });

  it('total keys stay lock-step with include', () => {
    const { raw, from, to } = diffFixture();
    const out = projectReleaseDiff(
      raw,
      from,
      to,
      { include: ['entities'] as IncludeFilter[] },
      { summaryOnly: true },
    );
    expect(out.pages).toBeUndefined();
    expect(out.total).toEqual({ entities: 4 });
    expect(out.total?.pages).toBeUndefined();
  });

  it('empty diff (from === to) → total zeros + empty lists', () => {
    const { from, to } = diffFixture();
    const emptyRaw: RawDelta = { from: { id: 2, name: 'v2' }, to: { id: 2, name: 'v2' }, entities: [], pages: [], files: [] };
    const out = projectReleaseDiff(emptyRaw, from, to, DIFF_INCLUDE, { summaryOnly: true });
    expect(out.total).toEqual({ entities: 0, pages: 0 });
    expect(out.entities).toEqual([]);
    expect(out.pages).toEqual([]);
  });
});

describe('resolvePagination — validation (0.1.70)', () => {
  it('applies defaults of limit 5 / offset 0', () => {
    expect(resolvePagination(undefined, undefined)).toEqual({ limit: DEFAULT_PAGE_LIMIT, offset: 0 });
  });

  it('passes through provided values', () => {
    expect(resolvePagination(10, 2)).toEqual({ limit: 10, offset: 2 });
  });

  it('throws INVALID_PAGINATION on negative limit', () => {
    expect(() => resolvePagination(-1, 0)).toThrowError(
      expect.objectContaining({ code: 'INVALID_PAGINATION' }) as unknown as Error,
    );
  });

  it('throws INVALID_PAGINATION on negative offset', () => {
    let caught: unknown;
    try {
      resolvePagination(5, -3);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(DomainError);
    expect((caught as DomainError).code).toBe('INVALID_PAGINATION');
  });
});


/**
 * 0.2.40 — the response budget on `release_diff` / `release_show`.
 *
 * The hole these close: an over-budget delta used to be handed over oversized,
 * and the consumer had no way to tell a payload that fell out from a thing that
 * never changed. Every assertion below is about that distinction being
 * observable.
 */
describe('release budget — explicit degradation (0.2.40)', () => {
  /** A snapshot whose entity payloads are deliberately far past the budget. */
  function fatSnapshot(entityCount: number, chars: number): SpecSnapshot {
    return {
      release: {
        id: 9,
        name: 'v9',
        description: 'fat',
        createdBy: 'agent',
        createdAt: '2026-08-20T00:00:00.000Z',
      },
      serializer_versions: {},
      entities: Array.from({ length: entityCount }, (_, i) => ({
        type: 'endpoint',
        slug: `fat${i}`,
        op: 'create' as const,
        data: { name: `Fat ${i}`, blob: 'z'.repeat(chars) },
      })),
      pages: [],
    };
  }

  function fatRaw(entityCount: number): RawDelta {
    return {
      from: { id: 8, name: 'v8' },
      to: { id: 9, name: 'v9' },
      entities: Array.from({ length: entityCount }, (_, i) => ({
        type: 'endpoint',
        slug: `fat${i}`,
        op: 'created' as const,
      })),
      pages: [],
    } as unknown as RawDelta;
  }

  const ENTITIES_ONLY = { include: ['entities'] as IncludeFilter[] };

  it('[ac:ac-release-diff-ponad-budzet-element-z-t] every over-budget item is returned marked, never omitted, and the envelope says how to retry', () => {
    const count = 6;
    // Each payload is a third of the budget, so the window cannot hold all six.
    const to = fatSnapshot(count, Math.floor(DEFAULT_BUDGET_CHARS / 3));
    const out = projectReleaseDiff(fatRaw(count), null, to, ENTITIES_ONLY, { limit: count });

    const entities = out.entities as MCPEntityDelta[];
    // NOTHING is dropped: the window asked for six and six came back.
    expect(entities).toHaveLength(count);
    expect(entities.map((e) => e.slug)).toEqual(['fat0', 'fat1', 'fat2', 'fat3', 'fat4', 'fat5']);
    // The ones past the cut kept their identity and lost their payload.
    const degraded = entities.filter((e) => e.truncated === true);
    expect(degraded.length).toBeGreaterThan(0);
    for (const e of degraded) {
      expect(e.after).toBeUndefined();
      expect(e.before).toBeUndefined();
      expect(e.slug).toBeTruthy();
      expect(e.op).toBe('create');
    }
    // The retry instruction lives on the envelope, and ONLY there.
    expect(out.truncationHint).toContain('summaryOnly');
    expect(out.truncationHint).toMatch(/entityTypes|limit|offset/);
    for (const e of entities) expect(e).not.toHaveProperty('truncationHint');
  });

  it('2.1.11 — the hint names the one-entity rung, targeted at the first entity that lost its payload', () => {
    const count = 6;
    const to = fatSnapshot(count, Math.floor(DEFAULT_BUDGET_CHARS / 3));
    const out = projectReleaseDiff(fatRaw(count), null, to, ENTITIES_ONLY, { limit: count });
    const firstCut = (out.entities as MCPEntityDelta[]).find((e) => e.truncated === true)!;
    expect(out.truncationHint).toContain("(2) one entity — `entityTypes` with its one type plus `slugs`");
    expect(out.truncationHint).toContain(`entityTypes: ['endpoint'], slugs: ['${firstCut.slug}']`);
    expect(out.truncationHint).toContain('(5) `summaryOnly: true`');
  });

  it('2.1.11 — `slugs` narrows the initial diff to one `create` entry whose `after` is the state in `to`', () => {
    const to = fatSnapshot(3, 10);
    const out = projectReleaseDiff(fatRaw(3), null, to, { ...ENTITIES_ONLY, entityTypes: ['endpoint'], slugs: ['fat1'] });
    expect(out.total!.entities).toBe(1);
    const [only] = out.entities as MCPEntityDelta[];
    expect(only!.op).toBe('create');
    expect(only!.after).toEqual(to.entities[1]!.data);
  });

  it('[ac:ac-gwarancja-pierwszej-pozycji-w-release] the first item keeps its payload even when it alone busts the budget', () => {
    // One entity, three times the whole budget: a single-item call is already
    // the smallest possible retry, so degrading it would be a dead end.
    const to = fatSnapshot(2, DEFAULT_BUDGET_CHARS * 3);
    const out = projectReleaseDiff(fatRaw(2), null, to, ENTITIES_ONLY, { limit: 2 });

    const entities = out.entities as MCPEntityDelta[];
    expect(entities[0]!.truncated).toBeUndefined();
    expect(entities[0]!.after).toBeDefined();
    // ...and the second one, which had no room left at all, still came back.
    expect(entities[1]!.truncated).toBe(true);
    expect(entities).toHaveLength(2);
  });

  it('[ac:ac-gwarancja-pierwszej-pozycji-w-release] release_show never returns an empty window because one row was large', () => {
    const out = projectSpecSnapshot(snapshot(8, 6), { include: ['entities'] }, { limit: 8 });
    expect((out.entities ?? []).length).toBeGreaterThan(0);
    expect(out.total).toEqual({ entities: 8 });
  });

  it('[ac:ac-summaryonly-jest-gwarantowanym-dnem-d] summaryOnly fits any delta: it pages the identity map instead of losing rows', () => {
    // 4000 identity rows — the map itself is what busts the budget here.
    const count = 4000;
    const to = fatSnapshot(count, 0);
    const out = projectReleaseDiff(fatRaw(count), null, to, ENTITIES_ONLY, { summaryOnly: true });

    expect(out.total).toEqual({ entities: count });
    const shown = (out.entities ?? []).length;
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(count);
    // The response actually fits.
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(DEFAULT_BUDGET_CHARS * 1.1);
    // And the hint names the cursor to resume from — which light mode honours.
    expect(out.truncationHint).toContain(`offset: ${shown}`);

    const next = projectReleaseDiff(fatRaw(count), null, to, ENTITIES_ONLY, {
      summaryOnly: true,
      offset: shown,
    });
    // Resuming continues where the first call stopped: no row is lost, only postponed.
    expect((next.entities as Array<{ slug: string }>)[0]!.slug).toBe(`fat${shown}`);
  });

  it('[ac:ac-asymetria-ciecia-snapshot-encji-wypad] the cut follows the payload: an entity snapshot drops whole, a section body is cut as text', () => {
    const big = 'x'.repeat(DEFAULT_BUDGET_CHARS);
    const rawPages = [
      { rootId: 'pages', path: 'pages/a.md', op: 'created', added_sections: [{ anchor: 'aaaaaa11', heading: 'A', content: big }], removed_sections: [], modified_sections: [], moved_sections: [], frontmatter_diff: null, xml_refs_diff: null },
      { rootId: 'pages', path: 'pages/b.md', op: 'created', added_sections: [{ anchor: 'bbbbbb22', heading: 'B', content: big }], removed_sections: [], modified_sections: [], moved_sections: [], frontmatter_diff: null, xml_refs_diff: null },
    ];
    const raw = {
      from: { id: 8, name: 'v8' },
      to: { id: 9, name: 'v9' },
      entities: [
        { type: 'endpoint', slug: 'fat0', op: 'created' as const },
        { type: 'endpoint', slug: 'fat1', op: 'created' as const },
      ],
      pages: rawPages,
    } as unknown as RawDelta;
    const to = {
      ...fatSnapshot(2, DEFAULT_BUDGET_CHARS),
      pages: rawPages.map((p) => ({ path: p.path, op: 'create' as const, data: {} })),
    };

    const out = projectReleaseDiff(raw, null, to, { include: ['entities', 'pages'] }, { limit: 2 });

    // Entity side: the snapshot is GONE, not shortened — half a serialized
    // record is malformed data, not a smaller record.
    const degradedEntity = (out.entities as MCPEntityDelta[]).find((e) => e.truncated === true)!;
    expect(degradedEntity.after).toBeUndefined();
    expect(degradedEntity.before).toBeUndefined();

    // Section side: `content` is STILL THERE, just shorter — and marked.
    const degradedSection = (out.pages as MCPPageDelta[])
      .flatMap((p) => p.sections)
      .find((s) => s.truncated === true)!;
    expect(degradedSection).toBeDefined();
    expect(typeof degradedSection.content).toBe('string');
    expect(degradedSection.content!.length).toBeGreaterThan(0);
    expect(degradedSection.content!.length).toBeLessThan(big.length);
    expect(degradedSection.anchor).toBeTruthy();
  });

  it('a delta that fits carries no marker at all — absence of `truncated` is a guarantee', () => {
    const out = projectReleaseDiff(fatRaw(2), null, fatSnapshot(2, 10), ENTITIES_ONLY, { limit: 2 });
    expect(out.truncationHint).toBeUndefined();
    for (const e of out.entities as MCPEntityDelta[]) expect(e.truncated).toBeUndefined();
  });

  /**
   * `offset` is ONE parameter over TWO dimensions, so a light response that
   * starves one of them hands back a cursor nobody can follow: told to resume
   * at the entities' offset, a caller carries it onto the pages map and skips
   * every page row in between — postponed rows that never arrive, which is the
   * silent loss this whole release exists to abolish.
   */
  it('[ac:ac-summaryonly-jest-gwarantowanym-dnem-d] summaryOnly does not starve the second dimension, and its hint is followable', () => {
    const count = 4000;
    const raw = {
      ...fatRaw(count),
      pages: Array.from({ length: count }, (_, i) => ({
        rootId: 'pages',
        path: `pages/very/long/path/to/page-${i}.md`,
        op: 'created',
        added_sections: [],
        removed_sections: [],
        modified_sections: [],
        moved_sections: [],
        frontmatter_diff: null,
        xml_refs_diff: null,
      })),
    } as unknown as RawDelta;
    const out = projectReleaseDiff(raw, null, fatSnapshot(count, 0), DIFF_INCLUDE, {
      summaryOnly: true,
    });

    const entities = (out.entities ?? []).length;
    const pages = (out.pages ?? []).length;
    // Neither dimension is reduced to a token row by the other's spending.
    expect(entities).toBeGreaterThan(100);
    expect(pages).toBeGreaterThan(100);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(DEFAULT_BUDGET_CHARS * 1.1);

    // Each cursor is valid on ITS OWN dimension, and the hint says to page one
    // dimension at a time rather than carrying a cursor across both.
    expect(out.truncationHint).toContain('include');
    const resumed = projectReleaseDiff(raw, null, fatSnapshot(count, 0), { include: ['pages'] }, {
      summaryOnly: true,
      offset: pages,
    });
    expect((resumed.pages as Array<{ path: string }>)[0]!.path).toContain(`page-${pages}.md`);
  });

  /**
   * The per-section cut does not bound a PAGE: a page carries as many sections
   * as it has, so without a whole-page ceiling a degraded window still comes
   * back oversized — wearing a `truncated` marker that says the budget was
   * applied while the response proves it was not.
   */
  it('[ac:ac-release-diff-ponad-budzet-element-z-t] a degraded page is bounded as a whole, not only section by section', () => {
    const body = 'y'.repeat(5_000);
    const page = (path: string) => ({
      path,
      op: 'created',
      added_sections: Array.from({ length: 200 }, (_, i) => ({
        anchor: `a${String(i).padStart(7, '0')}`,
        heading: `H${i}`,
        content: body,
      })),
      removed_sections: [],
      modified_sections: [],
      moved_sections: [],
      frontmatter_diff: null,
      xml_refs_diff: null,
    });
    const raw = {
      from: { id: 8, name: 'v8' },
      to: { id: 9, name: 'v9' },
      entities: [],
      pages: [page('pages/a.md'), page('pages/b.md'), page('pages/c.md'), page('pages/d.md')],
    } as unknown as RawDelta;

    const out = projectReleaseDiff(raw, null, fatSnapshot(0, 0), { include: ['pages'] }, {
      limit: 4,
    });

    // Every page and every section is still there — degradation, not dropping.
    const pages = out.pages as MCPPageDelta[];
    expect(pages).toHaveLength(4);
    for (const p of pages) expect(p.sections).toHaveLength(200);
    expect(out.truncationHint).toBeDefined();
    /*
     * The first page is exempt, as everywhere else in this module: a
     * single-page window is already the smallest retry, so "ask for less"
     * would be unfollowable. Every page AFTER it is what this asserts, and
     * before the whole-page ceiling each of them alone ran to a megabyte.
     */
    for (const p of pages.slice(1)) {
      expect(JSON.stringify(p).length).toBeLessThan(DEFAULT_BUDGET_CHARS);
    }
    // 2.1.5 — and the degraded tail is charged against the SAME budget: the
    // content of the whole response stays under it, not each page on its own.
    // (Eight hundred section identities are the floor no cut can go under —
    // the section window is the remedy for that, and the hint names it.)
    const content = pages.flatMap((p) => p.sections).reduce((n, s) => n + (s.content?.length ?? 0), 0);
    expect(content).toBeLessThanOrEqual(DEFAULT_BUDGET_CHARS);
    expect(out.truncationHint).toContain("pages/a.md'], sectionOffset: 1, sectionLimit: 1");
  });
});

describe('projectReleaseDiff — the unreleased `to` (0.2.62)', () => {
  /**
   * L2 stamps `{ id: 0, name: 'current' }` because `computeDelta` wants a row
   * shape; 0 is a release id, and a consumer must not have to know that this
   * particular one is a placeholder. The translation happens here so BOTH
   * unreleased paths — SQL and git-anchored — come through it.
   */
  it('reports the live side as `id: null`, never as release 0', () => {
    const { raw, from, to } = diffFixture();
    const out = projectReleaseDiff(
      { ...raw, to: { id: 0, name: 'current' } },
      from,
      to,
      DIFF_INCLUDE,
      { summaryOnly: true },
    );
    expect(out.to).toEqual({ id: null, name: 'current' });
  });

  it('leaves a frozen `to` exactly as L2 gave it', () => {
    const { raw, from, to } = diffFixture();
    const out = projectReleaseDiff(raw, from, to, DIFF_INCLUDE, { summaryOnly: true });
    expect(out.to).toEqual({ id: 2, name: 'v2' });
  });

  /** A real release id that happens to be named `current` is still a release. */
  it('does not null out a non-zero id just because the name matches', () => {
    const { raw, from, to } = diffFixture();
    const out = projectReleaseDiff(
      { ...raw, to: { id: 9, name: 'current' } },
      from,
      to,
      DIFF_INCLUDE,
      { summaryOnly: true },
    );
    expect(out.to).toEqual({ id: 9, name: 'current' });
  });
});

describe('projectReleaseDiff — section deltas on the shared section parser (2.0.0)', () => {
  it('each delta carries kind + headingPath; the preamble is its own delta; content is the own body', async () => {
    const { FileSerializer } = await import('../../services/file-serializer.js');
    const ser = new FileSerializer({ root: '/x', rootId: 'pages' } as never);
    const before = ['intro', '', '<!-- anchor: parent01 -->', '## Parent', 'own', '', '<!-- anchor: child001 -->', '### Child', 'old', ''].join('\n');
    const after = before.replace('intro', 'intro 2').replace('old', 'new').replace('## Parent', '## Parent renamed');
    const fileDiff = ser.diff(ser.snapshotFromContent('p.md', before), ser.snapshotFromContent('p.md', after), 'p.md');
    const release = (id: number, name: string): SpecSnapshot['release'] => ({
      id, name, description: '', createdBy: 'agent', createdAt: '2026-06-19T00:00:00.000Z',
    });
    const snap = (id: number, content: string): SpecSnapshot => ({
      release: release(id, `v${id}`),
      serializer_versions: {},
      entities: [],
      pages: [{ path: 'p.md', op: 'update', data: { content } }],
    });
    const out = projectReleaseDiff(
      { from: { id: 1, name: 'v1' }, to: { id: 2, name: 'v2' }, entities: [], pages: [fileDiff] },
      snap(1, before),
      snap(2, after),
      { include: ['pages'] },
    );
    const sections = (out.pages as MCPPageDelta[])[0]!.sections;
    const preamble = sections.find((s) => s.kind === 'preamble')!;
    expect(preamble).toMatchObject({ anchor: '~preamble', headingPath: [] });
    expect(preamble.heading).toBeUndefined();
    const child = sections.find((s) => s.anchor === 'child001')!;
    expect(child).toMatchObject({ kind: 'section', heading: 'Child', headingPath: ['Parent renamed'] });
    expect(child.content).not.toContain('own');
    const parent = sections.find((s) => s.anchor === 'parent01')!;
    expect(parent.content).toContain('<before_change>## Parent</before_change>');
    expect(parent.content).toContain('<after_change>## Parent renamed</after_change>');
  });
});

/**
 * 2.1.5 — the section window of one page, and sizes in the light map. Computed
 * after the section diff and the MCP projection, so one fixture covers both the
 * git and the SQLite tracks.
 */
describe('release_diff — section window and sizes (2.1.5)', () => {
  const release = (id: number): SpecSnapshot['release'] => ({
    id, name: `v${id}`, description: '', createdBy: 'agent', createdAt: '2026-10-01T00:00:00.000Z',
  });
  const snap = (id: number, fm?: Record<string, unknown>): SpecSnapshot => ({
    release: release(id),
    serializer_versions: {},
    entities: [],
    pages: [{ path: 'big.md', op: 'update', data: { content: '', ...(fm ? { frontmatter: fm } : {}) } }],
  });
  /** A page with `count` added sections of `body` chars each, one pure move, and a frontmatter change. */
  function bigPage(count: number, body: string, op: FileDiff['op'] = 'modified'): FileDiff {
    return {
      ...emptyPage('big.md', op),
      added_sections: Array.from({ length: count }, (_, i) => ({
        kind: 'section', anchor: `s${String(i).padStart(7, '0')}`, heading: `S${i}`, level: 2, parent: null, headingPath: [],
        content: `${body}${i}`,
      })) as unknown as FileDiff['added_sections'],
      moved_sections: [{ anchor: 'moved001' }] as unknown as FileDiff['moved_sections'],
      frontmatter_diff: {} as unknown as FileDiff['frontmatter_diff'],
    };
  }
  const run = (page: FileDiff, options: Parameters<typeof projectReleaseDiff>[4]) =>
    projectReleaseDiff(
      { from: { id: 1, name: 'v1' }, to: { id: 2, name: 'v2' }, entities: [], pages: [page] },
      snap(1, { a: 1 }),
      snap(2, { a: 2 }),
      { include: ['pages'] },
      options,
    );

  it('[ac:ac-l3-mcp-release-diff-summaryonly-true-2] the light row of every page carries `sections` and `size`', () => {
    const out = run(bigPage(3, 'abc'), { summaryOnly: true });
    const [row] = out.pages as MCPPageDeltaLight[];
    // `size` counts heavy-mode `content` only: `<after_change>` wrapping included, the pure move as 0.
    const each = '<after_change>abc0</after_change>'.length;
    expect(row).toEqual({ rootId: 'pages', path: 'big.md', op: 'update', sections: 4, size: each * 3 });
    expect(row).not.toHaveProperty('sectionMap');
  });

  it('[ac:ac-l3-mcp-release-diff-summaryonly-true-3] with one path the light row carries a section map, sizes and no content', () => {
    const out = run(bigPage(2, 'abc'), { summaryOnly: true, singlePath: true, sectionOffset: 1, sectionLimit: 1 });
    const [row] = out.pages as MCPPageDeltaLight[];
    // The map is complete — the section window is ignored in light mode.
    expect(row!.sectionMap).toHaveLength(3);
    expect(row!.sectionMap![0]).toEqual({
      anchor: 's0000000', kind: 'section', heading: 'S0', headingPath: [], size: '<after_change>abc0</after_change>'.length,
    });
    expect(row!.sectionMap![2]).toMatchObject({ anchor: 'moved001', moved: true, size: 0 });
    for (const r of row!.sectionMap!) expect(r).not.toHaveProperty('content');
    expect(out.total!.sections).toBe(3);
  });

  it('[ac:ac-l3-mcp-release-diff-z-dokladnie-jedna] sectionLimit: 1 returns exactly the section at sectionOffset', () => {
    const page = bigPage(5, 'x');
    for (const at of [0, 2, 5]) {
      const out = run(page, { singlePath: true, sectionOffset: at, sectionLimit: 1 });
      const [p] = out.pages as MCPPageDelta[];
      expect(p!.sections).toHaveLength(1);
      // Position 5 is the pure move: it occupies a position like any other.
      expect(p!.sections[0]!.anchor).toBe(at === 5 ? 'moved001' : `s${String(at).padStart(7, '0')}`);
      // frontmatter only in the window starting at 0.
      if (at === 0) expect(p!.frontmatter).toEqual({ before: { a: 1 }, after: { a: 2 } });
      else expect(p).not.toHaveProperty('frontmatter');
    }
  });

  it('[ac:ac-l3-mcp-release-diff-z-jedna-sciezka-w] total.sections counts every changed section, whatever the window', () => {
    const page = bigPage(5, 'x');
    for (const w of [{}, { sectionOffset: 3 }, { sectionLimit: 1 }, { sectionOffset: 99, sectionLimit: 2 }]) {
      const out = run(page, { singlePath: true, ...w });
      expect(out.total!.sections).toBe(6);
    }
    // A window past the end is an empty list, not an error.
    const past = run(page, { singlePath: true, sectionOffset: 99 });
    expect((past.pages as MCPPageDelta[])[0]!.sections).toEqual([]);
    // Without one path there is no `total.sections`, and no window either.
    expect(run(page, {}).total).not.toHaveProperty('sections');
  });

  it('create and delete pages window like updates — every section is changed', () => {
    for (const op of ['created', 'deleted'] as const) {
      const out = run(bigPage(4, 'x', op), { singlePath: true, sectionOffset: 1, sectionLimit: 2 });
      expect(out.total!.sections).toBe(5);
      expect((out.pages as MCPPageDelta[])[0]!.sections).toHaveLength(2);
    }
  });

  it('the first section of a window, over the budget on its own, comes back cut as text — never empty', () => {
    const out = run(bigPage(3, 'q'.repeat(DEFAULT_BUDGET_CHARS * 2)), { singlePath: true, sectionLimit: 2 });
    const [p] = out.pages as MCPPageDelta[];
    expect(p!.sections).toHaveLength(2);
    expect(p!.sections[0]!.truncated).toBe(true);
    expect(p!.sections[0]!.content!.length).toBeGreaterThan(0);
    expect(p!.sections[1]!.truncated).toBe(true);
    // The hint names the page and the next sectionOffset.
    expect(out.truncationHint).toContain("paths: ['pages/big.md'], sectionOffset: 1");
    // The pointer also bounds the next window (only one section fitted) and
    // says to drop `roots`, which `paths` cannot be combined with.
    expect(out.truncationHint).toContain('sectionOffset: 1, sectionLimit: 1');
    expect(out.truncationHint).toContain('without `roots`');
    expect(out.truncationHint).toContain('summaryOnly');
  });

  /**
   * 2.1.78 (M17) — the floor of the ladder. The window counts positions, not
   * characters, so `sectionLimit: 1` is the smallest read: when its only
   * section outgrows the budget on its own, the hint says the rest cannot be
   * read through this operation and points at nothing further.
   */
  it('[ac:ac-release-diff-z-sectionlimit-1-ktorego] projection: sectionLimit 1 whose only section exceeds the budget → cut as text, truncated, and a hint that names no next offset and no further call', () => {
    const out = run(bigPage(3, 'q'.repeat(DEFAULT_BUDGET_CHARS * 2)), { singlePath: true, sectionOffset: 1, sectionLimit: 1 });
    const [p] = out.pages as MCPPageDelta[];
    expect(p!.sections).toHaveLength(1);
    expect(p!.sections[0]!.anchor).toBe('s0000001');
    expect(p!.sections[0]!.truncated).toBe(true);
    expect(p!.sections[0]!.content!.length).toBeGreaterThan(0);
    expect(p!.sections[0]!.content!.length).toBeLessThan(DEFAULT_BUDGET_CHARS);
    const hint = out.truncationHint!;
    expect(hint).toContain('section at position 1 of page pages/big.md');
    expect(hint).toContain('cannot be read through release_diff');
    // No next window, no ladder rung, no other call.
    expect(hint).not.toMatch(/sectionOffset:/);
    expect(hint).not.toContain('sectionLimit');
    expect(hint).not.toContain('summaryOnly');
    expect(hint).not.toMatch(/continue with|retry/i);
    // The rest of the ladder is unchanged for a window of two.
    const two = run(bigPage(3, 'q'.repeat(DEFAULT_BUDGET_CHARS * 2)), { singlePath: true, sectionLimit: 2 });
    expect(two.truncationHint).toContain("sectionOffset: 1, sectionLimit: 1");
  });

  /**
   * 2.1.79 (M17) — the floor only holds when the cut section is the response's
   * only payload. Sharing the budget with entity rows, the section does not
   * exceed it on its own: the hint names the SAME section again with
   * `include: ['pages']`, never the next offset.
   */
  it('[ac:ac-release-diff-z-include-obu-wymiarow-i] projection: both dimensions, sectionLimit 1, the section cut because entity rows shared the budget → retry the same sectionOffset with include: [\'pages\']', () => {
    const half = Math.floor(DEFAULT_BUDGET_CHARS / 2);
    const toSnap: SpecSnapshot = {
      ...snap(2, { a: 2 }),
      entities: [{ type: 'endpoint', slug: 'e1', op: 'create', data: { name: 'E1', blob: 'z'.repeat(half) } }],
    };
    const page = bigPage(3, 'q'.repeat(Math.floor(DEFAULT_BUDGET_CHARS * 0.7)));
    const out = projectReleaseDiff(
      {
        from: { id: 1, name: 'v1' },
        to: { id: 2, name: 'v2' },
        entities: [{ type: 'endpoint', slug: 'e1', op: 'created', changes: [] }],
        pages: [page],
      } as unknown as RawDelta,
      snap(1, { a: 1 }),
      toSnap,
      { include: ['entities', 'pages'] },
      { singlePath: true, sectionOffset: 1, sectionLimit: 1 },
    );
    expect((out.entities as MCPEntityDelta[]).length).toBe(1);
    const [p] = out.pages as MCPPageDelta[];
    expect(p!.sections).toHaveLength(1);
    expect(p!.sections[0]!.truncated).toBe(true);
    const hint = out.truncationHint!;
    expect(hint).toContain("paths: ['pages/big.md'], sectionOffset: 1, sectionLimit: 1, include: ['pages']");
    // Not the next offset, and not the floor's "cannot be read".
    expect(hint).not.toContain('sectionOffset: 2');
    expect(hint).not.toContain('cannot be read');

    // Regression of the narrowed criterion: without entity rows the same cut is the floor.
    const alone = run(bigPage(3, 'q'.repeat(DEFAULT_BUDGET_CHARS * 2)), { singlePath: true, sectionOffset: 1, sectionLimit: 1 });
    expect(alone.truncationHint).toContain('cannot be read through release_diff');
    expect(alone.truncationHint).not.toContain("include: ['pages']");
  });

  /**
   * 2.1.80 (M17) — a window wider than one section (`sectionLimit` > 1, or none)
   * keeps the LADDER hint: the page's path and the next section offset. Neither
   * the floor nor the `include: ['pages']` retry, which belong to `sectionLimit: 1`.
   */
  it('[ac:ac-release-diff-z-jedna-sciezka-w-paths] one path, a window wider than one section whose sections overflow the budget → the ladder hint with the page path and the next sectionOffset, not the floor nor include: [\'pages\']', () => {
    // Five sections of 0.6 budget each: any two of them overflow the budget.
    const page = bigPage(5, 'w'.repeat(Math.floor(DEFAULT_BUDGET_CHARS * 0.6)));
    for (const window of [{ sectionLimit: 2 }, { sectionLimit: 4 }, {}] as const) {
      const out = run(page, { singlePath: true, sectionOffset: 0, ...window });
      const [p] = out.pages as MCPPageDelta[];
      const at = p!.sections.findIndex((sec) => sec.truncated);
      expect(at, JSON.stringify(window)).toBeGreaterThanOrEqual(0);
      expect(p!.sections[at]!.truncated).toBe(true);
      const hint = out.truncationHint!;
      // The ladder: the page's path and the position where the next window starts.
      expect(hint).toContain(`page \`pages/big.md\` did not fit from section ${at} on`);
      expect(hint).toContain(`paths: ['pages/big.md'], sectionOffset: ${at}`);
      // Not the floor, not the retry of the same section without entity rows.
      expect(hint).not.toContain('cannot be read through release_diff');
      expect(hint).not.toContain('exceeds the response budget on its own');
      expect(hint).not.toContain("include: ['pages']");
    }
  });

  it('sections that do not fit resume through the section window, named in the hint', () => {
    const out = run(bigPage(20, 'w'.repeat(Math.floor(DEFAULT_BUDGET_CHARS / 8))), { singlePath: true });
    const [p] = out.pages as MCPPageDelta[];
    const at = p!.sections.findIndex((sec) => sec.truncated);
    expect(at).toBeGreaterThan(0);
    expect(p!.sections).toHaveLength(21);
    expect(out.truncationHint).toContain(`sectionOffset: ${at}`);
  });

  it('[ac:ac-serializowana-odpowiedz-operacji-odcz] a single-page or light response stays within DEFAULT_BUDGET_CHARS', () => {
    const body = 'v'.repeat(Math.floor(DEFAULT_BUDGET_CHARS / 10));
    const many = Array.from({ length: 6 }, (_, i) => ({ ...bigPage(12, body), path: `p${i}.md` }));
    const raw = { from: { id: 1, name: 'v1' }, to: { id: 2, name: 'v2' }, entities: [], pages: many } as RawDelta;
    const responses = [
      projectReleaseDiff(raw, snap(1), snap(2), { include: ['pages'] }, { summaryOnly: true }),
      // A heavy page window whose pages each outgrow the budget: the degraded
      // tail is charged too.
      projectReleaseDiff(raw, snap(1), snap(2), { include: ['pages'] }, { limit: 6 }),
      // A page whose section identities alone outgrow the budget, read through
      // the window the hint names.
      run(bigPage(40, body), { singlePath: true, sectionOffset: 1, sectionLimit: 1 }),
      run(bigPage(40, body), { singlePath: true }),
      run(bigPage(40, body), { singlePath: true, sectionOffset: 10, sectionLimit: 20 }),
    ];
    for (const r of responses) expect(JSON.stringify(r).length).toBeLessThanOrEqual(DEFAULT_BUDGET_CHARS);
  });

  it('a first page bigger than the whole budget drops its guarantee to the section level', () => {
    const body = 'v'.repeat(Math.floor(DEFAULT_BUDGET_CHARS / 10));
    const raw = {
      from: { id: 1, name: 'v1' }, to: { id: 2, name: 'v2' }, entities: [],
      pages: [bigPage(30, body), { ...bigPage(2, 'small'), path: 'p2.md' }],
    } as RawDelta;
    const out = projectReleaseDiff(raw, snap(1), snap(2), { include: ['pages'] }, { limit: 5 });
    const [first] = out.pages as MCPPageDelta[];
    expect(first!.sections).toHaveLength(31);
    expect(JSON.stringify(first).length).toBeLessThanOrEqual(DEFAULT_BUDGET_CHARS);
    const at = first!.sections.findIndex((sec) => sec.truncated);
    expect(out.truncationHint).toContain(`paths: ['pages/big.md'], sectionOffset: ${at}`);
  });
});
