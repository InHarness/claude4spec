/**
 * The behaviours the brief names as worth testing outright.
 *
 * Each of these is a claim that only shows up as a bug in an agent's SESSION —
 * a page-2 result that silently repeats page 1, an empty search that looked
 * like an absence, a refusal that gave no way forward. None of them are visible
 * in a type signature, so they are asserted here.
 */

import os from 'node:os';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../../../tests/helpers/test-db.js';
import { applyPagesOverride } from './pages-override.js';
import { applyProjection } from '../db/projection.js';
import type { DataDeclaration } from '../../shared/plugin-host/data-schema.js';
import {
  createDiscoveryCore,
  findReferencesAll,
  getEntitiesAll,
  listEntitiesAll,
  MAX_ANCHORS_PER_CALL,
} from './index.js';
import { DEFAULT_BUDGET_CHARS, MAX_HUNK_CHARS, MAX_PATTERN_CHARS } from './budget.js';
import { RawEntityReader } from './raw-entity-reader.js';
import { PageSource } from './page-source.js';
import { hostDefaultFields } from './search/fields.js';
import { RootRegistry } from '../roots/registry.js';
import { PagesService } from '../services/pages.js';
import { PROJECTION_IDS, ProjectionStatusRegistry } from '../services/projection-status.js';
import { SerializationEngine } from '../core/plugin-host/serialization-engine.js';
import { serializeSection } from '../serialization/serializers/section.js';
import type { DiscoveryCore, SectionResultItem } from './types.js';
import type { BackendModule, ProjectPluginHost } from '../core/plugin-host/types.js';
import type { Root } from '../../shared/types.js';
import { acFixtureModule as acBackendModule } from '../../../tests/helpers/ac-fixture.js';
import { z } from 'zod';
import matter from 'gray-matter';
import { ownBodyOf, parseSections } from '../../shared/section-parser.js';

/**
 * 2.0.0: the fixture declares its OWN schema and gets its own generated table.
 *
 * It used to carry `table: 'diagram'` and borrow that type's rows — a trick the
 * declarative contract makes both unnecessary and impossible, since a table name
 * is derived from the type slug and can no longer be pointed elsewhere. Owning
 * its schema is also the stronger fixture: it proves the discovery core works
 * for a type the host has never heard of, rather than for `diagram` under
 * another name.
 */
const WIDGET_DATA: DataDeclaration = {
  schema: {
    title: { type: 'string', required: true, maxLength: 200, default: 'Untitled' },
    format: { type: 'enum', values: ['mermaid', 'd2'], required: true, default: 'mermaid' },
    source: { type: 'string', required: true, default: '' },
  },
};

function widgetModule(): BackendModule {
  return {
    type: 'widget',
    data: WIDGET_DATA,
    slugPattern: [{ op: 'slugify', field: 'source' }],
    payloadVersion: 1,
    label: 'Widget',
    labelPlural: 'Widgets',
    pathPrefix: '/widgets',
    systemPrompt: {
      roleNoun: 'Widgets',
    },
    backend: { crud: { createSchema: { source: z.string(), format: z.string() } } } as BackendModule['backend'],
  };
}

function host(active: BackendModule[], available: BackendModule[] = active): ProjectPluginHost {
  const byType = new Map(available.map((m) => [m.type, m]));
  const activeTypes = new Set(active.map((m) => m.type));
  return {
    listAvailable: () => available,
    listEntities: () => active,
    listCommands: () => [],
    listSubagents: () => [],
    getEntity: (t: string) => (activeTypes.has(t) ? (byType.get(t) ?? null) : null),
    getAvailable: (t: string) => byType.get(t) ?? null,
    isActive: (t: string) => activeTypes.has(t),
    partition: () => ({ active: [...activeTypes], inactive: [], unknown: [] }),
    shadowReport: () => [],
    mountBackend: () => {},
    registerMcpServer: () => {},
    buildMcpServers: () => [],
    entityExists: () => false,
    registerEntityService: () => {},
    getEntityService: () => null,
    snapshot: () => ({}) as never,
    restore: () => ({}) as never,
    diff: () => ({}) as never,
    clearMcpFactories: () => {},
  } as unknown as ProjectPluginHost;
}

const pagesRoot = (dir = 'pages'): Root => ({
  id: 'pages',
  name: 'Pages',
  dir,
  kind: 'pages',
  builtin: true,
});

/**
 * A second, non-builtin page root. 2.1.8: every user root is of kind `pages`,
 * so it carries a section index and sits in the reference graph like the
 * built-in one — there is no degraded "flat" regime left to model.
 */
const notesRoot = (): Root => ({
  id: 'notes',
  name: 'Notes',
  dir: 'notes',
  kind: 'pages',
  builtin: false,
});

describe('discovery core', () => {
  let cwd: string;
  let db: Database.Database;

  function core(
    roots: Root[],
    modules: BackendModule[] = [widgetModule()],
    projectionStatus?: ProjectionStatusRegistry,
    /** 0.2.95 — the search time budget's test seam; see `DiscoveryDeps`. */
    searchBudgetMs?: number,
  ): DiscoveryCore {
    const pluginHost = host(modules);
    const reader = new RawEntityReader(db, pluginHost);
    return createDiscoveryCore({
      reader,
      db,
      host: pluginHost,
      serialization: new SerializationEngine(pluginHost),
      roots,
      projectDir: cwd,
      packageVersion: 'test',
      ...(projectionStatus ? { projectionStatus } : {}),
      ...(searchBudgetMs !== undefined ? { searchBudgetMs } : {}),
    });
  }

  async function writePage(dir: string, rel: string, body: string): Promise<void> {
    const abs = path.join(cwd, dir, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, body, 'utf-8');
  }

  /**
   * `level` used to be hardcoded to 2 here, which made the index disagree with
   * the document for any page that nests: a `###` heading was recorded as a
   * sibling of the `##` above it. Nothing noticed until `get_sections` started
   * deriving subtree COVERAGE from `heading_level` — the real indexer has always
   * written the true level, so the helper was the only liar.
   */
  function indexSection(row: {
    rootId: string;
    anchor: string;
    page: string;
    heading: string;
    start: number;
    end: number;
    level?: number;
    /**
     * 0.2.46 — `section_index.body`, the section as authored. Defaults to `''`
     * because the cases below that call `indexSection` directly are about
     * COORDINATES, and the reader under test still slices bodies out of the
     * file. `indexPageLikeTheIndexer` fills it for real.
     */
    body?: string;
    /**
     * 0.2.59 — the enclosing section's anchor, the column `get_page_outline`
     * builds its tree from. Defaults to NULL: most cases below are about
     * COORDINATES on one flat page, and a helper that guessed a parent from
     * `level` would be inventing a hierarchy the case never stated.
     */
    parent?: string | null;
  }): void {
    db.prepare(
      `INSERT INTO section_index
         (rootId, anchor, page_path, parent_anchor, heading_level, heading_text,
          content_hash, body, line_start, line_end, paragraph_count)
       VALUES (?, ?, ?, ?, ?, ?, 'hash', ?, ?, ?, 1)`,
    ).run(
      row.rootId,
      row.anchor,
      row.page,
      row.parent ?? null,
      row.level ?? 2,
      row.heading,
      row.body ?? '',
      row.start,
      row.end,
    );
  }

  /**
   * Indexes a page the way `section-indexer.ts` does: over the
   * frontmatter-STRIPPED body, `line_start` = 1-based heading line,
   * `line_end` = the next same-or-shallower heading's anchor line (exclusive),
   * else the line count.
   *
   * Deriving the coordinates instead of hand-writing them is the point: a test
   * that hardcodes them can agree with a buggy reader by accident, which is how
   * the frontmatter shift below went unnoticed the first time.
   */
  async function indexPageLikeTheIndexer(rootId: string, dir: string, relPath: string): Promise<void> {
    const raw = await fs.readFile(path.join(cwd, dir, relPath), 'utf-8');
    const content = matter(raw).content;
    const lines = content.split('\n');
    // 2.0.0 — the shared section parser, exactly as the real indexer runs it:
    // anchor ABOVE the heading, `line_start` = top of the anchor block,
    // `line_end` = end of the OWN body, `body` = the own body as authored.
    for (const sec of parseSections(content, { frontmatter: false }).sections) {
      if (!sec.anchor) continue;
      indexSection({
        rootId,
        anchor: sec.anchor,
        page: relPath,
        heading: sec.heading,
        start: sec.startLine,
        end: sec.ownEndLine,
        level: sec.level,
        body: ownBodyOf(lines, sec),
      });
    }
  }

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-discovery-test-'));
    db = createTestDb();
    applyProjection(db, [widgetModule()]);
    await fs.mkdir(path.join(cwd, 'pages'), { recursive: true });
  });

  afterEach(async () => {
    db.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  describe('get_page refuses ambiguity with a way forward', () => {
    it('without rootId, names the roots that exist', async () => {
      const c = core([pagesRoot()]);
      await expect(c.getPage({ rootId: '', path: 'a.md' })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        hint: expect.stringContaining('pages'),
      });
    });

    it('a cut item on an indexed root names get_sections and the write, never the range get_page refuses', async () => {
      await writePage(
        'pages',
        'big.md',
        `<!-- anchor: aaaa0001 -->\n# H\n\nshort\n<!-- anchor: aaaa0002 -->\n## Big\n\n${'x'.repeat(DEFAULT_BUDGET_CHARS + 1000)}\n`,
      );
      const c = core([pagesRoot()]);
      const page = await c.getPage({ rootId: 'pages', path: 'big.md' });
      expect(page.truncated).toBe(true);
      expect(page.message).toMatch(/get_sections/);
      expect(page.message).toMatch(/update_sections/);
      expect(page.message).toMatch(/expectedHash/);
      expect(page.message).not.toMatch(/range/);
      expect(page).not.toHaveProperty('truncationHint');
    });

    /**
     * The hash is of the FILE, not of the payload that fit. A hash of the returned
     * prefix would look identical and arm a guard that can never pass.
     *
     * 2.1.14 — the criterion no longer pins a response contract; it is the hash
     * clause alone, which is exactly what is asserted here.
     */
    it('[ac:ac-get-page-zwraca-hash-liczony-z-pelneg] a truncated page still carries the hash of the whole file', async () => {
      const body = `# H\n\n${'x'.repeat(DEFAULT_BUDGET_CHARS + 1000)}\n`;
      await writePage('pages', 'big.md', body);
      const c = core([pagesRoot()]);
      const page = await c.getPage({ rootId: 'pages', path: 'big.md' });
      expect(page.truncated).toBe(true);
      expect(page.results[0]!.body!.length).toBeLessThan(body.length);
      const sha = (text: string) => createHash('sha256').update(text, 'utf-8').digest('hex');
      // The hash of the file on disk — what a write's `expectedHash` is compared against…
      expect(page.hash).toBe(sha(await fs.readFile(path.join(cwd, 'pages', 'big.md'), 'utf-8')));
      expect(page.hash).toBe(sha(body));
      // …never of the part that fit in the budget.
      expect(page.hash).not.toBe(sha(page.results[0]!.body!));
      expect(page.hash).not.toBe(sha(`# H\n${page.results[0]!.body!}`));
    });

    /**
     * 2.1.8 — one cut message, on every page root. A non-builtin root used to be
     * able to lack a section index and got a `range` variant; that regime is
     * gone, so `notes` gets exactly the message `pages` gets.
     */
    it('the cut message on a non-builtin page root is the same single variant — no range', async () => {
      await writePage(
        'notes',
        'big.md',
        `<!-- anchor: aaaa0001 -->\n# H\n\nshort\n<!-- anchor: aaaa0002 -->\n## Big\n\n${'x'.repeat(DEFAULT_BUDGET_CHARS + 1000)}\n`,
      );
      const c = core([pagesRoot(), notesRoot()]);
      const page = await c.getPage({ rootId: 'notes', path: 'big.md' });
      expect(page.truncated).toBe(true);
      expect(page.message).toMatch(/aaaa0002/);
      expect(page.message).toMatch(/get_sections/);
      expect(page.message).toMatch(/update_sections/);
      expect(page.message).toMatch(/expectedHash/);
      expect(page.message).not.toMatch(/range/);
    });
  });

  describe('get_page — the page as a collection of sections (2.1.6)', () => {
    const PAGE =
      '---\ntitle: Snapshots\ntags: [a, b]\n---\nIntro line.\n\n' +
      '<!-- anchor: m17top000 -->\n# M17\n\n' +
      '<!-- anchor: m17top001 -->\n## Cel\n\nAutor zamraża <single_element type="diagram" slug="flow"/>\n\n' +
      '### Untagged\n\nno anchor yet\n';

    it('[ac:ac-get-page-na-roocie-indeksowanym-zwrac] [ac:ac-body-itemu-get-page-nie-zawiera-linii] [ac:ac-naglowek-ktoremu-indekser-nie-wstrzyk] one item per section in document order, keyed by anchor; body without the anchor and heading lines', async () => {
      await writePage('pages', 'm.md', PAGE);
      const page = await core([pagesRoot()]).getPage({ rootId: 'pages', path: 'm.md' });
      expect(page.results.map((i) => [i.anchor, i.heading_text, i.heading_level])).toEqual([
        ['m17top000', 'M17', 1],
        ['m17top001', 'Cel', 2],
        [undefined, 'Untagged', 3],
      ]);
      expect(page.results[0]!.body).toBe('\n');
      expect(page.results[1]!.body).toBe('\nAutor zamraża <single_element type="diagram" slug="flow"/>\n\n');
      for (const item of page.results) {
        expect(item.body).not.toMatch(/<!-- anchor:/);
        expect(item.body).not.toMatch(/^#/m);
      }
      // A heading the indexer has not tagged: the KEY is absent, not null.
      expect(page.results[2]).not.toHaveProperty('anchor');
      expect(page).not.toHaveProperty('content');
    });

    it('[ac:ac-frontmatter-raw-w-odpowiedzi-get-page] frontmatter is { raw, fields } with raw verbatim; preamble is the text above the first heading', async () => {
      await writePage('pages', 'm.md', PAGE);
      const page = await core([pagesRoot()]).getPage({ rootId: 'pages', path: 'm.md' });
      expect(page.frontmatter).toEqual({
        raw: '---\ntitle: Snapshots\ntags: [a, b]\n---\n',
        fields: { title: 'Snapshots', tags: ['a', 'b'] },
      });
      expect(page.preamble).toBe('Intro line.\n\n');
    });

    it('[ac:ac-odpowiedz-get-page-dla-strony-bez-tek] a page with no text before its first heading carries no preamble', async () => {
      await writePage('pages', 'p.md', '# A\n\nbody\n');
      const page = await core([pagesRoot()]).getPage({ rootId: 'pages', path: 'p.md' });
      expect(page).not.toHaveProperty('preamble');
      expect(page).not.toHaveProperty('frontmatter');
    });

    it('[ac:ac-strona-bez-zadnego-naglowka-wraca-z-g] a page with no heading comes back as results: [] with everything in the preamble', async () => {
      await writePage('pages', 'p.md', '---\na: 1\n---\njust prose\nmore\n');
      const page = await core([pagesRoot()]).getPage({ rootId: 'pages', path: 'p.md' });
      expect(page.results).toEqual([]);
      expect(page.preamble).toBe('just prose\nmore\n');
    });

    it('[ac:ac-przy-bledzie-skladni-yaml-frontmatter] a YAML syntax error drops fields, never the read — raw is there to repair it', async () => {
      await writePage('pages', 'p.md', '---\ntitle: [unclosed\n---\n# A\n');
      const page = await core([pagesRoot()]).getPage({ rootId: 'pages', path: 'p.md' });
      expect(page.frontmatter).toEqual({ raw: '---\ntitle: [unclosed\n---\n' });
      expect(page.results).toHaveLength(1);
    });

    it('[ac:ac-get-page-po-przekroczeniu-budzetu-zwra] [ac:ac-message-odpowiedzi-get-page-ucietej-b] an over-budget item keeps anchor and heading, loses body, and message names EVERY cut anchor', async () => {
      const big = 'x'.repeat(DEFAULT_BUDGET_CHARS);
      await writePage(
        'pages',
        'big.md',
        `<!-- anchor: aaaa0001 -->\n# One\n\nfirst\n<!-- anchor: aaaa0002 -->\n## Two\n\n${big}\n<!-- anchor: aaaa0003 -->\n## Three\n\nthird\n`,
      );
      const page = await core([pagesRoot()]).getPage({ rootId: 'pages', path: 'big.md' });
      expect(page.truncated).toBe(true);
      expect(page.results[0]).toEqual({ anchor: 'aaaa0001', heading_text: 'One', heading_level: 1, body: '\nfirst\n' });
      expect(page.results[1]).toEqual({ anchor: 'aaaa0002', heading_text: 'Two', heading_level: 2, truncated: true });
      expect(page.results[2]).toEqual({ anchor: 'aaaa0003', heading_text: 'Three', heading_level: 2, truncated: true });
      expect(page.message).toContain('aaaa0002');
      expect(page.message).toContain('aaaa0003');
      expect(page.message).toMatch(/get_sections/);
    });

    it('the skeletons of the cut items and the message naming them stay inside the budget', async () => {
      const lines: string[] = [];
      for (let i = 0; i < 300; i++) {
        lines.push(`<!-- anchor: s${String(i).padStart(7, '0')} -->`, `## Section number ${i}`, '', '"quoted"\n'.repeat(40));
      }
      await writePage('pages', 'many.md', lines.join('\n'));
      const page = await core([pagesRoot()]).getPage({ rootId: 'pages', path: 'many.md' });
      expect(page.truncated).toBe(true);
      expect(page.results).toHaveLength(300);
      expect(page.message).toContain('s0000299');
      expect(JSON.stringify(page).length).toBeLessThanOrEqual(DEFAULT_BUDGET_CHARS);
    });

    it('a first body cut as text is priced as JSON — escapes included', async () => {
      await writePage('pages', 'nl.md', `<!-- anchor: aaaa0001 -->\n# One\n\n${'"\n'.repeat(DEFAULT_BUDGET_CHARS)}`);
      const page = await core([pagesRoot()]).getPage({ rootId: 'pages', path: 'nl.md' });
      expect(page.results[0]!.truncated).toBe(true);
      expect(page.results[0]!.body!.length).toBeGreaterThan(0);
      expect(JSON.stringify(page).length).toBeLessThanOrEqual(DEFAULT_BUDGET_CHARS);
    });

    it('the first item is never reduced to its heading — its body is cut as text', async () => {
      await writePage('pages', 'big.md', `<!-- anchor: aaaa0001 -->\n# One\n\n${'x'.repeat(DEFAULT_BUDGET_CHARS + 500)}\n`);
      const page = await core([pagesRoot()]).getPage({ rootId: 'pages', path: 'big.md' });
      expect(page.truncated).toBe(true);
      expect(page.results[0]!.body!.length).toBeGreaterThan(0);
      expect(page.results[0]!.truncated).toBe(true);
      expect(JSON.stringify(page).length).toBeLessThanOrEqual(DEFAULT_BUDGET_CHARS + 1000);
    });

    it('[ac:ac-preambula-wieksza-niz-budzet-odpowied] [ac:ac-message-odpowiedzi-get-page-z-preambu] [ac:ac-odpowiedz-get-page-z-preambula-ucieta] an over-budget preamble comes back as a prefix, and message says the preamble was cut', async () => {
      const pre = 'p'.repeat(DEFAULT_BUDGET_CHARS + 500);
      await writePage('pages', 'big.md', `${pre}\n# A\n\nbody\n`);
      const page = await core([pagesRoot()]).getPage({ rootId: 'pages', path: 'big.md' });
      expect(page.truncated).toBe(true);
      expect(pre.startsWith(page.preamble!)).toBe(true);
      expect(page.preamble!.length).toBeLessThan(pre.length);
      expect(page.message).toMatch(/preamble was cut/);
    });

    it('on every page root — non-builtin included — an item carries its anchor when present', async () => {
      await writePage('notes', 'n.md', '<!-- anchor: aaaa0001 -->\n# A\n\nbody\n## B\n\nno anchor yet\n');
      const c = core([pagesRoot(), notesRoot()]);
      const whole = await c.getPage({ rootId: 'notes', path: 'n.md' });
      expect(whole.results[0]).toMatchObject({ anchor: 'aaaa0001', heading_text: 'A', heading_level: 1 });
      expect(whole.results[1]).toMatchObject({ heading_text: 'B' });
      expect(whole.results[1]).not.toHaveProperty('anchor');
    });

    it('[ac:ac-get-page-wywolane-z-parametrem-range] get_page with a stale `range` ends in INVALID_ARGUMENT, not in the whole page', async () => {
      await writePage('pages', 'a.md', '<!-- anchor: aaaa0001 -->\n# A\n\none\ntwo\n');
      const c = core([pagesRoot()]);
      // The same page without `range` answers — so the refusal is about the
      // parameter, and the page it would otherwise have returned is real.
      const whole = await c.getPage({ rootId: 'pages', path: 'a.md' });
      expect(whole.results).toHaveLength(1);
      // Ignoring it would hand the whole page to a caller who believes it narrowed.
      // Every spelling a stale caller might send — the old object, a CLI string —
      // reaches the same refusal.
      for (const range of [{ start: 4, end: 4 }, '1:20']) {
        let answer: unknown = undefined;
        let refusal: unknown = undefined;
        try {
          answer = await c.getPage({ rootId: 'pages', path: 'a.md', range });
        } catch (err) {
          refusal = err;
        }
        expect(answer).toBeUndefined();
        expect(refusal).toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringContaining('no line window') });
      }
    });

    it('[ac:ac-message-odmowy-get-page-z-parametrem] the refusal message of get_page with `range` points to get_page_outline, then to get_sections', async () => {
      await writePage('pages', 'a.md', '<!-- anchor: aaaa0001 -->\n# A\n\none\ntwo\n');
      const c = core([pagesRoot()]);
      const refusal = (await c
        .getPage({ rootId: 'pages', path: 'a.md', range: { start: 1, end: 2 } })
        .then(
          () => {
            throw new Error('get_page with range did not refuse');
          },
          (err: unknown) => err,
        )) as { code: string; message: string; hint: string };
      expect(refusal.code).toBe('INVALID_ARGUMENT');
      // The repair path is IN the message — outline first, sections second.
      const outlineAt = refusal.message.indexOf('get_page_outline');
      const sectionsAt = refusal.message.indexOf('get_sections');
      expect(outlineAt).toBeGreaterThan(-1);
      expect(sectionsAt).toBeGreaterThan(outlineAt);
      // The hint spells the same order as calls on this very page.
      expect(refusal.hint).toContain('get_page_outline({ rootId: "pages", path: "a.md" })');
      expect(refusal.hint.indexOf('get_sections')).toBeGreaterThan(refusal.hint.indexOf('get_page_outline'));
      // It never proposes the line window it just refused.
      expect(refusal.message).not.toMatch(/range: \{|--range/);
    });

    it('a missing page is PAGE_NOT_FOUND', async () => {
      await expect(core([pagesRoot()]).getPage({ rootId: 'pages', path: 'nope.md' })).rejects.toMatchObject({
        code: 'PAGE_NOT_FOUND',
      });
    });
  });

  describe('pagination over equal scores', () => {
    it('two hits with identical scores neither repeat nor vanish across pages', async () => {
      // Same line number in two files ⇒ identical score. Without the identity
      // tie-break, the order between them is whatever the filesystem said, and
      // page 2 re-serves what page 1 already delivered.
      await writePage('pages', 'a.md', 'needle here\n');
      await writePage('pages', 'b.md', 'needle here\n');
      await writePage('pages', 'c.md', 'needle here\n');
      const c = core([pagesRoot()]);

      const first = await c.searchPages({ query: 'needle', mode: 'hits', limit: 2, offset: 0 });
      const second = await c.searchPages({ query: 'needle', mode: 'hits', limit: 2, offset: 2 });
      if (first.mode !== 'hits' || second.mode !== 'hits') throw new Error('expected hit mode');

      const key = (h: (typeof first.items)[number]) => `${h.rootId}:${h.path}:${h.line}`;
      const seen = [...first.items.map(key), ...second.items.map(key)];
      expect(new Set(seen).size).toBe(3);
      expect(first.total).toBe(3);
      expect(first.hasMore).toBe(true);
      expect(second.hasMore).toBe(false);
    });
  });

  describe('search_entities reports what it actually searched', () => {
    beforeEach(() => {
      db.prepare(`INSERT INTO widget (slug, format, source) VALUES ('flow', 'mermaid', 'graph TD')`).run();
    });

    it('[ac:ac-search-entities-zakres-z-jednego-zrodla-4] an explicit `fields` replaces the derived scope: a field outside the schema yields nothing, and searchedFields reveals the scope', () => {
      const c = core([pagesRoot()]);
      const result = c.searchEntities({ type: 'widget', query: 'mermaid', fields: ['nope.not_a_field'] });
      // 0.2.95 — `map` is the default rung now, and `searchedFields` is in the
      // envelope of all three, so this assertion never needed the costly one.
      if (result.mode !== 'map') throw new Error('expected map mode');
      expect(result.items).toEqual([]);
      // The distinction the field exists for: this is NOT "there is no such
      // entity", it is "you looked somewhere that holds nothing".
      expect(result.searchedFields).toEqual(['nope.not_a_field']);
    });

    it('[ac:ac-search-entities-zakres-z-jednego-zrodla-3] with no fields argument, the scope is the text paths derived from the type\'s data.schema', () => {
      const c = core([pagesRoot()]);
      const result = c.searchEntities({ type: 'widget', query: 'mermaid' });
      if (result.mode !== 'map') throw new Error('expected map mode');
      // Exactly the derivation — the schema's text leaves plus the host's
      // identity paths — not a list any declaration supplied.
      expect(result.searchedFields).toEqual(hostDefaultFields(widgetModule()).map((f) => f.path));
      expect(result.searchedFields).toEqual(expect.arrayContaining(['title', 'format', 'source']));
      expect(result.items.map((i) => i.slug)).toEqual(['flow']);
      // A value held only in `source` is found too: the derived scope is what was searched.
      const bySource = c.searchEntities({ type: 'widget', query: 'graph TD' });
      if (bySource.mode !== 'map') throw new Error('expected map mode');
      expect(bySource.items.map((i) => i.slug)).toEqual(['flow']);
    });

    it('[ac:ac-search-entities-zakres-z-jednego-zrodla-4] an explicit `fields` wins over the derived scope — a value outside the named field is not found', () => {
      const c = core([pagesRoot()]);
      const derived = c.searchEntities({ type: 'widget', query: 'graph TD' });
      const narrowed = c.searchEntities({ type: 'widget', query: 'graph TD', fields: ['format'] });
      if (derived.mode !== 'map' || narrowed.mode !== 'map') throw new Error('expected map mode');
      expect(derived.items.map((i) => i.slug)).toEqual(['flow']);
      expect(narrowed.searchedFields).toEqual(['format']);
      expect(narrowed.items).toEqual([]);
    });

    it('[ac:ac-search-entities-zakres-z-jednego-zrodla-2] searchedFields comes back in every mode — count, map and hits — with or without a match', () => {
      const c = core([pagesRoot()]);
      for (const mode of ['count', 'map', 'hits'] as const) {
        for (const query of ['mermaid', 'no-such-text']) {
          const result = c.searchEntities({ type: 'widget', query, mode });
          expect(result.mode).toBe(mode);
          expect(result.searchedFields).toEqual(expect.arrayContaining(['source']));
        }
        const byRegex = c.searchEntities({ type: 'widget', regex: 'merm.id', mode, fields: ['format'] });
        expect(byRegex.searchedFields).toEqual(['format']);
      }
    });

    it('[ac:ac-search-entities-zakres-z-jednego-zrodla-5] every active entity type answers with a non-empty searchedFields', () => {
      /**
       * Three shapes, one of which derives no text path from its own fields
       * beyond the reserved `title` — the guarantee is per type, so it is
       * asserted for each type the host lists as active, not for one.
       */
      const tally: BackendModule = {
        ...widgetModule(),
        type: 'tally',
        label: 'Tally',
        labelPlural: 'Tallies',
        pathPrefix: '/tallies',
        slugPattern: [{ op: 'slugify', field: 'title' }],
        data: {
          schema: {
            title: { type: 'string', required: true, maxLength: 200, default: 'Untitled' },
            count: { type: 'number', default: 0 },
            done: { type: 'boolean', default: false },
          },
        },
      };
      const modules = [widgetModule(), tally, acBackendModule];
      applyProjection(db, [tally, acBackendModule]);
      const c = core([pagesRoot()], modules);
      const active = host(modules).listEntities().map((m) => m.type);
      expect(active).toEqual(['widget', 'tally', 'ac']);
      for (const type of active) {
        for (const mode of ['count', 'map'] as const) {
          const result = c.searchEntities({ type, query: 'anything', mode });
          expect(result.searchedFields.length, `${type} (${mode})`).toBeGreaterThan(0);
        }
      }
    });
  });

  /**
   * 2.2.8 (brief §13.2) — search paths are spelled as the logical schema spells
   * its keys, never as the SQLite columns those keys project to.
   *
   * The fixture holds the two shapes the identifier rule actually changes: a
   * camelCase key (`opisTresci` → column `opis_tresci`) and a key with a
   * diacritic (`zasięg` → column `zasieg`), plus a camelCase key INSIDE an
   * embedded object, so the dotted form is covered past the first segment.
   */
  describe('search_entities — schema-spelled field paths (2.2.8)', () => {
    const NOTE_DATA: DataDeclaration = {
      schema: {
        title: { type: 'string', required: true, maxLength: 200, default: 'Untitled' },
        opisTresci: { type: 'string', default: '' },
        'zasięg': { type: 'string', default: '' },
        metaDane: { type: 'object', fields: { autorPracy: { type: 'string' } } },
      },
    };

    function noteModule(): BackendModule {
      return {
        type: 'notatka',
        data: NOTE_DATA,
        slugPattern: [{ op: 'slugify', field: 'title' }],
        payloadVersion: 1,
        label: 'Notatka',
        labelPlural: 'Notatki',
        pathPrefix: '/notatki',
        systemPrompt: { roleNoun: 'Notatki' },
        backend: { crud: { createSchema: { title: z.string() } } } as BackendModule['backend'],
      };
    }

    function noteCore(): DiscoveryCore {
      applyProjection(db, [widgetModule(), noteModule()]);
      // Written by COLUMN, as the projection stores it — the search must map back.
      db.prepare(
        `INSERT INTO notatka (slug, title, opis_tresci, zasieg, meta_dane) VALUES (?, ?, ?, ?, ?)`,
      ).run('n1', 'Plain', 'opis z kaucja w tresci', 'zasieg krajowy', JSON.stringify({ autorPracy: 'Kowalska' }));
      return core([pagesRoot()], [widgetModule(), noteModule()]);
    }

    it('searchableFields and the default searchedFields carry schema keys, never column names', () => {
      const c = noteCore();
      const searchable = c.describeTypes({ types: ['notatka'] }).types[0]!.searchableFields;
      expect(searchable).toEqual(expect.arrayContaining(['opisTresci', 'zasięg', 'metaDane.autorPracy']));
      for (const column of ['opis_tresci', 'zasieg', 'meta_dane.autorPracy', 'meta_dane.autor_pracy']) {
        expect(searchable).not.toContain(column);
      }
      const result = c.searchEntities({ type: 'notatka', query: 'kaucja' });
      expect(result.searchedFields).toEqual(searchable);
      if (result.mode !== 'map') throw new Error('expected map mode');
      expect(result.items.map((i) => i.slug)).toEqual(['n1']);
    });

    it('a path taken from searchableFields and passed in `fields` finds the text stored in that field', () => {
      const c = noteCore();
      const searchable = c.describeTypes({ types: ['notatka'] }).types[0]!.searchableFields;
      const cases: Array<[string, string]> = [
        ['opisTresci', 'kaucja'],
        ['zasięg', 'krajowy'],
        ['metaDane.autorPracy', 'Kowalska'],
      ];
      for (const [path, query] of cases) {
        expect(searchable).toContain(path);
        const result = c.searchEntities({ type: 'notatka', query, fields: [path], mode: 'hits' });
        if (result.mode !== 'hits') throw new Error('expected hits');
        expect(result.searchedFields, path).toEqual([path]);
        expect(result.items.map((i) => i.slug), path).toEqual(['n1']);
        // The hunk names the schema key too, a legal `select` value.
        const head = path.split('.')[0]!;
        expect(result.items[0]!.hunks?.map((h) => h.field), path).toEqual([head]);
      }
    });

    it('a SQLite column name passed in `fields` selects nothing — it is not a search path', () => {
      const c = noteCore();
      for (const [column, query] of [
        ['opis_tresci', 'kaucja'],
        ['zasieg', 'krajowy'],
      ] as const) {
        const result = c.searchEntities({ type: 'notatka', query, fields: [column] });
        if (result.mode !== 'map') throw new Error('expected map mode');
        expect(result.searchedFields).toEqual([column]);
        expect(result.items).toEqual([]);
      }
    });
  });

  /**
   * 0.2.95 — `search_entities` reaches the shape `search_pages` already had.
   *
   * Every case below is a claim that only shows up as a bug in an agent's
   * session: a default rung that quietly shipped field text into the context, a
   * `score` two calls could not compare, a pattern refused for crossing a line
   * in the one operation where crossing a line is the point, a scan that hung.
   */
  describe('search_entities — parity with search_pages (0.2.95)', () => {
    /**
     * A fixture with the four properties the contract needs to be provable:
     * a field whose value crosses a LINE, a field whose COLUMN is renamed (so
     * the hunk's `field` has to be mapped back to a `select` name), a
     * `contentBearing` field (which does get a row column, so excluding it from
     * the evidence is doing real work), and a long field for the hunk ceiling.
     */
    const GADGET_DATA: DataDeclaration = {
      schema: {
        title: { type: 'string', required: true, maxLength: 200, default: 'Untitled' },
        summary: { type: 'string', required: true, default: '' },
        note: { type: 'string', column: 'gadget_note', default: '' },
        body: { type: 'string', contentBearing: true, default: '' },
      },
    };

    function gadgetModule(): BackendModule {
      return {
        type: 'gadget',
        data: GADGET_DATA,
        slugPattern: [{ op: 'slugify', field: 'title' }],
        payloadVersion: 1,
        label: 'Gadget',
        labelPlural: 'Gadgets',
        pathPrefix: '/gadgets',
        systemPrompt: { roleNoun: 'Gadgets' },
        backend: { crud: { createSchema: { title: z.string() } } } as BackendModule['backend'],
      };
    }

    function gadgets(rows: Array<{ slug: string; title: string; summary?: string; note?: string; body?: string }>) {
      applyProjection(db, [widgetModule(), gadgetModule()]);
      for (const r of rows) {
        db.prepare(
          `INSERT INTO gadget (slug, title, summary, gadget_note, body) VALUES (?, ?, ?, ?, ?)`,
        ).run(r.slug, r.title, r.summary ?? '', r.note ?? '', r.body ?? '');
      }
    }

    const gadgetCore = (budgetMs?: number) =>
      core([pagesRoot()], [widgetModule(), gadgetModule()], undefined, budgetMs);

    it('[ac:ac-search-entities-w-trybie-map-nie-zwra] the default rung is `map`, and it carries no entity content', () => {
      gadgets([{ slug: 'g1', title: 'Kaucja', summary: 'a deposit held until return' }]);
      const result = gadgetCore().searchEntities({ type: 'gadget', query: 'deposit' });
      if (result.mode !== 'map') throw new Error(`expected map, got ${result.mode}`);
      expect(result.items).toEqual([{ slug: 'g1', title: 'Kaucja', matchCount: 1 }]);
      // Not one character of the field that matched, and no evidence keys at all
      // — the whole point of the rung is that it is affordable by default.
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain('deposit held');
      expect(serialized).not.toContain('hunks');
      expect(serialized).not.toContain('omittedChars');
    });

    it('[ac:ac-encja-z-dwoma-dopasowaniami-wzorca-wr] two matches in ONE field are one row with matchCount 2', () => {
      gadgets([{ slug: 'g1', title: 'Plain', summary: 'kaucja and kaucja again' }]);
      const result = gadgetCore().searchEntities({ type: 'gadget', query: 'kaucja' });
      if (result.mode !== 'map') throw new Error('expected map');
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({ slug: 'g1', matchCount: 2 });
      expect(result.total).toBe(1);
    });

    it('[ac:ac-encja-z-dwoma-dopasowaniami-wzorca-wr] two matches in TWO different fields are also one row with matchCount 2', () => {
      // The same number from a different arrangement, which is the half of the
      // criterion a per-field implementation would get wrong: the unit of a HIT
      // is the entity, so neither shape may produce two rows sharing a slug.
      gadgets([{ slug: 'g1', title: 'Kaucja', summary: 'about the kaucja' }]);
      const result = gadgetCore().searchEntities({
        type: 'gadget',
        query: 'kaucja',
        fields: ['title', 'summary'],
      });
      if (result.mode !== 'map') throw new Error('expected map');
      expect(result.items).toEqual([{ slug: 'g1', title: 'Kaucja', matchCount: 2 }]);
      expect(result.items.map((i) => i.slug)).toEqual([...new Set(result.items.map((i) => i.slug))]);
    });

    it('[ac:ac-zadna-odpowiedz-search-entities-nie-n] no response carries `score`, in any of the three modes', () => {
      gadgets([{ slug: 'g1', title: 'Kaucja', summary: 'kaucja' }]);
      const c = gadgetCore();
      for (const mode of ['count', 'map', 'hits'] as const) {
        const result = c.searchEntities({ type: 'gadget', query: 'kaucja', mode });
        expect(JSON.stringify(result)).not.toContain('score');
      }
    });

    it('[ac:ac-ranking-obu-operacji-wyszukiwania-sear] neither search operation returns a score', async () => {
      gadgets([{ slug: 'g1', title: 'Kaucja', summary: 'kaucja' }]);
      await writePage('pages', 'a.md', '# A\n\n## S\n\nkaucja here\n');
      indexSection({ rootId: 'pages', anchor: 'a1', page: 'a.md', heading: 'S', start: 3, end: 5 });
      const c = gadgetCore();
      const entities = c.searchEntities({ type: 'gadget', query: 'kaucja', mode: 'hits' });
      const pages = await c.searchPages({ query: 'kaucja', mode: 'hits' });
      // `matchCount` is the only number describing the strength of a hit, on
      // both sides — relevance needs a content index neither has.
      expect(JSON.stringify(entities)).not.toContain('score');
      expect(JSON.stringify(pages)).not.toContain('score');
      if (entities.mode !== 'hits') throw new Error('expected hits');
      expect(entities.items[0]).toHaveProperty('matchCount');
    });

    it('[ac:ac-ranking-search-entities-ma-determinist] `query` orders by relevance, `regex` by slug alone', () => {
      gadgets([
        { slug: 'zzz-exact', title: 'kaucja' },
        { slug: 'aaa-late', title: 'a long preamble then kaucja' },
        { slug: 'mmm-prefix', title: 'kaucja zwrotna' },
      ]);
      const c = gadgetCore();
      const byQuery = c.searchEntities({ type: 'gadget', query: 'kaucja', fields: ['title'] });
      if (byQuery.mode !== 'map') throw new Error('expected map');
      // exact > prefix > substring position, and the slug is only the tie-break:
      // `zzz-exact` wins despite sorting last alphabetically.
      expect(byQuery.items.map((i) => i.slug)).toEqual(['zzz-exact', 'mmm-prefix', 'aaa-late']);

      const byRegex = c.searchEntities({ type: 'gadget', regex: 'kaucja', fields: ['title'] });
      if (byRegex.mode !== 'map') throw new Error('expected map');
      // A pattern hit is binary — there is nothing to grade, so slug ascending
      // is the whole relation.
      expect(byRegex.items.map((i) => i.slug)).toEqual(['aaa-late', 'mmm-prefix', 'zzz-exact']);
    });

    it('[ac:ac-dwa-trafienia-searcha-o-identycznym-scor] paging over indistinguishable hits neither drops nor duplicates', () => {
      // Every row matches identically, so the relevance relation cannot separate
      // them and only the slug tie-break stands between `offset` and a page 2
      // that re-serves page 1.
      gadgets(['a', 'b', 'c', 'd', 'e'].map((k) => ({ slug: `g-${k}`, title: 'kaucja' })));
      const c = gadgetCore();
      const seen: string[] = [];
      for (let offset = 0; offset < 5; offset += 2) {
        const page = c.searchEntities({ type: 'gadget', query: 'kaucja', limit: 2, offset });
        if (page.mode !== 'map') throw new Error('expected map');
        expect(page.total).toBe(5);
        seen.push(...page.items.map((i) => i.slug));
      }
      expect(seen).toEqual(['g-a', 'g-b', 'g-c', 'g-d', 'g-e']);
      expect(new Set(seen).size).toBe(5);
    });

    it('[ac:ac-search-entities-regex-z-wzorcem-zawie] a line-crossing pattern MATCHES in entities and is refused in pages', async () => {
      gadgets([{ slug: 'g1', title: 'Multi', summary: 'first line\nsecond line' }]);
      await writePage('pages', 'a.md', '# A\n\nfirst line\nsecond line\n');
      const c = gadgetCore();

      // Entities: the unit is the whole field VALUE, so a value that really
      // crosses a line is matched rather than declared unmatchable.
      // Both line-crossing idioms, each written so it really CAN match the
      // value: `[\s\S]*` spans the break, and `\n` sits where the break is.
      for (const pattern of ['first[\\s\\S]*second', 'line\\nsecond']) {
        const hit = c.searchEntities({ type: 'gadget', regex: pattern, fields: ['summary'] });
        if (hit.mode !== 'map') throw new Error('expected map');
        expect(hit.items.map((i) => i.slug)).toEqual(['g1']);
      }

      // Pages: the unit is the LINE, so the same pattern could only ever match
      // nothing — and a silent zero is a worse answer than a refusal.
      await expect(c.searchPages({ regex: 'first[\\s\\S]*second' })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      });
      await expect(c.searchPages({ regex: '(?s)first.second' })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      });
    });

    it('[ac:ac-wzorzec-regex-dluzszy-niz-limit-dlugo] an over-long pattern is refused by BOTH operations, with the boundary in the message', async () => {
      gadgets([{ slug: 'g1', title: 'Kaucja' }]);
      const c = gadgetCore();
      const tooLong = 'a'.repeat(MAX_PATTERN_CHARS + 1);
      expect(() => c.searchEntities({ type: 'gadget', regex: tooLong })).toThrow(
        new RegExp(String(MAX_PATTERN_CHARS)),
      );
      await expect(c.searchPages({ regex: tooLong })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      });
      // Refused BEFORE execution: at the length above, the pattern is rejected
      // whether or not anything could have matched it.
      try {
        c.searchEntities({ type: 'gadget', regex: tooLong });
      } catch (err) {
        expect((err as { code: string }).code).toBe('INVALID_ARGUMENT');
        expect((err as Error).message).toContain(String(MAX_PATTERN_CHARS + 1));
      }
    });

    it('[ac:ac-przebieg-wyszukiwania-ktory-wyczerpie] an exhausted budget answers SEARCH_BUDGET_EXCEEDED, and the same pattern completes when the run fits', () => {
      gadgets([{ slug: 'g1', title: 'Kaucja' }, { slug: 'g2', title: 'Kaucja' }]);
      const pattern = 'kaucja';

      // A budget of zero is spent before the first entity, so the run refuses.
      // Not INVALID_ARGUMENT — the pattern was valid — and not a hang: the
      // check sits between entities, so the loop always reaches an answer.
      let refused: { code?: string; message?: string } = {};
      try {
        gadgetCore(0).searchEntities({ type: 'gadget', regex: pattern });
      } catch (err) {
        refused = err as { code?: string; message?: string };
      }
      expect(refused.code).toBe('SEARCH_BUDGET_EXCEEDED');
      expect(refused.code).not.toBe('INVALID_ARGUMENT');
      expect(refused.message).toContain('fields');
      expect(refused.message).not.toMatch(/\btype\b/);

      /*
       * The same UNCHANGED pattern, over a run that fits. The narrowing is
       * expressed as the budget rather than as `--type`/`--fields` on purpose:
       * the budget is checked once per entity of the type, so a `fields`
       * narrowing changes the work per entity and not the number of checks, and
       * a scope-based version of this assertion would only pass by timing luck.
       * `guards.test.ts` covers the valve NAMING with a clock it drives.
       */
      const fine = gadgetCore().searchEntities({ type: 'gadget', regex: pattern });
      if (fine.mode !== 'map') throw new Error('expected map');
      expect(fine.items.map((i) => i.slug)).toEqual(['g1', 'g2']);
    });

    it('[ac:ac-przebieg-ktorego-wykonanie-wzorca-mie] reads slower than the budget do not end a run whose matching fits', () => {
      gadgets([
        { slug: 'g1', title: 'Kaucja' },
        { slug: 'g2', title: 'Kaucja' },
        { slug: 'g3', title: 'Kaucja' },
      ]);
      /*
       * Every entity read stalls 40 ms of wall time against a 50 ms budget, so
       * the run spends well over the budget READING. Matching "kaucja" against a
       * title takes microseconds. A wall-clock deadline refused this run at the
       * second entity; the pattern-execution budget must not.
       */
      const stall = (ms: number) => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
          /* busy: a synchronous read the clock cannot tell from a slow disk */
        }
      };
      const original = RawEntityReader.prototype.getEntity;
      const spy = vi.spyOn(RawEntityReader.prototype, 'getEntity').mockImplementation(function (
        this: RawEntityReader,
        type: string,
        slug: string,
      ) {
        stall(40);
        return original.call(this, type, slug);
      });
      try {
        const started = Date.now();
        const result = gadgetCore(50).searchEntities({ type: 'gadget', regex: 'kaucja' });
        expect(Date.now() - started).toBeGreaterThan(50);
        if (result.mode !== 'map') throw new Error('expected map');
        expect(result.items.map((i) => i.slug)).toEqual(['g1', 'g2', 'g3']);
      } finally {
        spy.mockRestore();
      }
    });

    it('[ac:ac-kazdy-parametr-ktory-odmowa-search-bu] SEARCH_BUDGET_EXCEEDED of search_entities names `fields` as its only valve, never `type`', () => {
      gadgets([{ slug: 'g1', title: 'Kaucja' }]);
      let refused: { code?: string; message?: string; hint?: string } = {};
      try {
        gadgetCore(0).searchEntities({ type: 'gadget', regex: 'kaucja' });
      } catch (err) {
        refused = err as typeof refused;
      }
      expect(refused.code).toBe('SEARCH_BUDGET_EXCEEDED');
      expect(refused.message).toContain('fields');
      expect(refused.message).toContain('executing the pattern');
      // `type` stays a required parameter of the retry, but nothing calls it a
      // narrowing; limit/offset/mode are not valves either.
      expect(refused.message).not.toMatch(/\btype\b/);
      for (const notAValve of ['--type', 'limit', 'offset', 'mode']) {
        expect(refused.message).not.toContain(notAValve);
        expect(refused.hint).not.toContain(notAValve);
      }
      expect(refused.hint).toContain('fields: [');
    });

    it('[ac:ac-kazdy-hunk-zwrocony-przez-search-enti] a hunk`s field is a legal `select` value, even when the column was renamed', () => {
      gadgets([{ slug: 'g1', title: 'Plain', note: 'the kaucja note' }]);
      const c = gadgetCore();
      const result = c.searchEntities({ type: 'gadget', query: 'kaucja', mode: 'hits' });
      if (result.mode !== 'hits') throw new Error('expected hits');
      const hunks = result.items[0]!.hunks ?? [];
      expect(hunks).toHaveLength(1);
      expect(hunks[0]).toMatchObject({ text: 'the kaucja note', matches: 1 });
      // The value lives in the COLUMN `gadget_note`; the search path and the
      // hunk use the SCHEMA name, or the round trip below refuses.
      const field = hunks[0]!.field;
      expect(field).toBe('note');
      const back = c.getEntities({ type: 'gadget', slugs: ['g1'], select: [field] });
      expect(back.results[0]!.entity).toMatchObject({ note: 'the kaucja note' });
    });

    it('[ac:ac-zaden-hunk-search-entities-nie-pochod] no hunk comes from a contentBearing field, even when `fields` names it', () => {
      // The value IS on the row (a contentBearing field gets a column), so the
      // match is real and counted — the exclusion is about the EVIDENCE.
      gadgets([{ slug: 'g1', title: 'Plain', body: 'the kaucja body text' }]);
      const result = gadgetCore().searchEntities({
        type: 'gadget',
        query: 'kaucja',
        fields: ['body'],
        mode: 'hits',
      });
      if (result.mode !== 'hits') throw new Error('expected hits');
      expect(result.items[0]).toMatchObject({ slug: 'g1', matchCount: 1 });
      expect(result.items[0]!.hunks).toEqual([]);
      // `hits` never issues content a plain `get_entities` would withhold.
      expect(JSON.stringify(result)).not.toContain('kaucja body text');
      // And the echo still says where it looked, rather than being repaired.
      expect(result.searchedFields).toEqual(['body']);
    });

    it('[ac:ac-zapytanie-wielowyrazowe-w-search-entiti] a multi-word query matches only as a phrase, and an empty one matches nothing', () => {
      gadgets([
        { slug: 'g-phrase', title: 'kaucja zwrotna' },
        { slug: 'g-split', title: 'zwrotna, a potem kaucja' },
      ]);
      const c = gadgetCore();
      const phrase = c.searchEntities({ type: 'gadget', query: 'kaucja zwrotna', fields: ['title'] });
      if (phrase.mode !== 'map') throw new Error('expected map');
      // No tokenization, by decision: the row with both words in the other
      // order is NOT a hit. Word-order flexibility is the caller's, in `regex`.
      expect(phrase.items.map((i) => i.slug)).toEqual(['g-phrase']);

      const loose = c.searchEntities({ type: 'gadget', regex: 'kaucja|zwrotna', fields: ['title'] });
      if (loose.mode !== 'map') throw new Error('expected map');
      expect(loose.items.map((i) => i.slug)).toEqual(['g-phrase', 'g-split']);

      for (const query of ['', '   ']) {
        const empty = c.searchEntities({ type: 'gadget', query, fields: ['title'] });
        if (empty.mode !== 'map') throw new Error('expected map');
        // Zero hits, never everything — and a well-formed envelope, not a refusal.
        expect(empty.items).toEqual([]);
        expect(empty.total).toBe(0);
        expect(empty.searchedFields).toEqual(['title']);
      }
    });

    it('exactly one of query/regex: both, or neither, is refused with the call that would have worked', () => {
      gadgets([{ slug: 'g1', title: 'Kaucja' }]);
      const c = gadgetCore();
      expect(() => c.searchEntities({ type: 'gadget', query: 'a', regex: 'a' })).toThrow(/not both/);
      expect(() => c.searchEntities({ type: 'gadget' })).toThrow(/requires query or regex/);
      // `''` counts as PRESENT, so an empty phrase beside a pattern is still two
      // inputs — otherwise the exclusion would depend on a value, not a choice.
      expect(() => c.searchEntities({ type: 'gadget', query: '', regex: 'a' })).toThrow(/not both/);
    });

    it('`count` answers with both numbers: entities, and occurrences', () => {
      gadgets([
        { slug: 'g1', title: 'kaucja and kaucja' },
        { slug: 'g2', title: 'kaucja' },
      ]);
      const result = gadgetCore().searchEntities({
        type: 'gadget',
        query: 'kaucja',
        fields: ['title'],
        mode: 'count',
      });
      if (result.mode !== 'count') throw new Error('expected count');
      // `total` agrees with how the two rungs above paginate; `matches` is the
      // different question, and the difference is the whole reason for both.
      expect(result).toMatchObject({ total: 2, matches: 3 });
      expect(result).not.toHaveProperty('items');
    });

    it('a window past the per-hunk ceiling is cut, and the cut is declared in omittedChars', () => {
      gadgets([{ slug: 'g1', title: 'Plain', summary: `kaucja${'x'.repeat(2_000)}` }]);
      const result = gadgetCore().searchEntities({
        type: 'gadget',
        query: 'kaucja',
        fields: ['summary'],
        mode: 'hits',
      });
      if (result.mode !== 'hits') throw new Error('expected hits');
      const hit = result.items[0]!;
      // The window is a RADIUS in characters around the match, so it is bounded
      // by the ceiling rather than by the size of the field.
      expect(hit.hunks![0]!.text.length).toBeLessThanOrEqual(MAX_HUNK_CHARS);
      expect(hit.hunks![0]!.text.startsWith('kaucja')).toBe(true);
      expect(hit.omittedChars).toBe(0);

      /*
       * And when the WINDOW exceeds the ceiling, the remainder is stated. It
       * takes three matches to get there: one window is a 160-character radius,
       * so only merging — three matches 300 apart, each window touching the
       * next — builds a block past 600 without emitting a character twice.
       */
      db.prepare(`DELETE FROM gadget`).run();
      const spread = ['kaucja', 'x'.repeat(300), 'kaucja', 'x'.repeat(300), 'kaucja'].join('');
      gadgets([{ slug: 'g2', title: 'Plain', summary: spread }]);
      const wide = gadgetCore().searchEntities({
        type: 'gadget',
        query: 'kaucja',
        fields: ['summary'],
        mode: 'hits',
      });
      if (wide.mode !== 'hits') throw new Error('expected hits');
      expect(wide.items[0]!.omittedChars).toBeGreaterThan(0);

      /*
       * And the cut takes `matches` down with it. The three matches sit at 0,
       * 306 and 612; the ceiling lands at 600, so the third one is not in the
       * delivered text. Reporting 3 here would send a reader looking for an
       * occurrence that is provably not in the string they were handed —
       * `matches` counts what is INSIDE this hunk, not what the window covered
       * before it was trimmed. The entity-level `matchCount` still says 3.
       */
      const cut = wide.items[0]!.hunks![0]!;
      expect(cut.text.length).toBe(MAX_HUNK_CHARS);
      expect(cut.matches).toBe(2);
      expect(cut.text.split('kaucja').length - 1).toBe(cut.matches);
      expect(wide.items[0]!.matchCount).toBe(3);
    });
  });

  it('find_references on a target with no references succeeds with an empty list', async () => {
    const c = core([pagesRoot()]);
    const result = await c.findReferences({ target: 'entity', type: 'widget', slug: 'flow' });
    expect(result.references).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.hasMore).toBe(false);
  });

  it('[ac:ac-helper-serialize-host-type-view-entit] describe_types on a deactivated type is INVALID_TYPE carrying the active list', () => {
    const inactive = { ...widgetModule(), type: 'ghost' };
    const c = core([pagesRoot()], [widgetModule()]);
    void inactive;
    expect(() => c.describeTypes({ types: ['ghost'] })).toThrowError(
      expect.objectContaining({ code: 'INVALID_TYPE', hint: expect.stringContaining('widget') }),
    );
  });

  /**
   * 0.2.22 — `describe_types` takes no view, so there is no bad view to reject.
   *
   * The guard this replaces existed because the check lived in the MCP zod enum
   * and in the CLI's own list, two transport-local copies with no rule for
   * anyone else. What takes its place is `select` validation on `get_entities`,
   * which is one rule in the core and names the legal fields in its message.
   */
  it('get_entities rejects an unknown select name in the CORE, naming the legal ones', () => {
    const c = core([pagesRoot()], [widgetModule()]);
    expect(() => c.getEntities({ type: 'widget', slugs: ['a'], select: ['nope'] })).toThrowError(
      expect.objectContaining({
        code: 'INVALID_ARGUMENT',
        hint: expect.stringContaining('legal names'),
      }),
    );
    // A dotted path is the same refusal: a value collection is read whole.
    expect(() => c.getEntities({ type: 'widget', slugs: ['a'], select: ['parts.name'] })).toThrowError(
      expect.objectContaining({ code: 'INVALID_ARGUMENT' }),
    );
  });

  it('[ac:ac-operacja-overview-zwraca-per-aktywny] describe_types answers ONE schema per type', () => {
    const c = core([pagesRoot()], [widgetModule()]);
    const described = c.describeTypes({ types: ['widget'] }).types[0]!;
    /**
     * 0.2.22 removed `views` from the payload; 0.2.23 removes the five schemas
     * behind it. The old assertion here was "a type that computes ONE view still
     * answers all five" — a real guarantee while a type could compute one, and
     * meaningless now that none can. A caller reads one shape and narrows it
     * with `select`, so one schema is the whole truth about what it can receive.
     */
    expect(described).not.toHaveProperty('views');
    expect(Object.keys(described.schemas)).toEqual(['record']);
    expect(described.selectableFields).toContain('title');
    expect(described.payloadVersion).toBe(1);
    /**
     * Derived from `data.schema`, and CLOSED — for every type alike.
     *
     * The open `x-computed` variant is gone with the functions it existed for:
     * a schema had to stop promising `required` when the payload came out of a
     * function the host could not read. It reads every payload now.
     */
    const record = described.schemas.record as Record<string, unknown>;
    expect(record._auto).toBeUndefined();
    expect(record.additionalProperties).toBe(false);
    expect(record['x-computed']).toBeUndefined();
    const props = record.properties as Record<string, unknown>;
    expect(props._view).toBeUndefined();
    expect(props._generic).toBeUndefined();
  });

  describe('get_sections returns bodies, and edges when it cannot', () => {
    /**
     * 0.2.5 — the operation batches, so every assertion below reaches through
     * `results[]`. `one()` keeps the single-anchor cases readable without
     * hiding the envelope: it asserts the item IS a section (rather than an
     * error), which is exactly what a bare `results[0]` would let slip past.
     *
     * 0.2.16 — the test is on what the OTHER variant carries. A section item
     * used to be recognisable by its `edges`; now those ride only on a
     * truncated one, and `body` is optional too, so neither field identifies it.
     */
    const one = (result: Awaited<ReturnType<DiscoveryCore['getSections']>>): SectionResultItem => {
      expect(result.results).toHaveLength(1);
      const item = result.results[0]!;
      if ('error' in item) {
        throw new Error(`expected a section item, got ${JSON.stringify(item)}`);
      }
      return item;
    };

    /**
     * 0.2.6 — the second breaking change of the `get_section` → `get_sections`
     * migration, and the one a consumer would have learned about at runtime.
     *
     * A hash exists to settle "is what I hold still current". This response
     * hands over the CONTENT, so there is nothing left for a version of it to
     * settle — and a field kept "just in case" becomes a cache key somebody
     * builds a stale-detection scheme on. It stays where it does work: the
     * `section_index` column and the REST section endpoints.
     */
    it('carries no content_hash — the response is the content, not a version of it', async () => {
      await writePage('pages', 'h.md', ['# Top', '', '<!-- anchor: abcdef12 -->', '## S', '', 'body', ''].join('\n'));
      indexSection({ rootId: 'pages', anchor: 'abcdef12', page: 'h.md', heading: 'S', start: 3, end: 7 });
      const c = core([pagesRoot()]);

      const section = one(await c.getSections({ anchors: ['abcdef12'] }));

      expect(section).not.toHaveProperty('content_hash');
      expect(section).not.toHaveProperty('contentHash');
      // Not merely absent from the wire projection — absent from the section
      // serializer that feeds it, which is where a re-projection would find it
      // again. (0.2.23: a plain function, no longer a `detail` view dispatched
      // through the entity engine.)
      const record = serializeSection({
        rootId: 'pages',
        anchor: 'abcdef12',
        pagePath: 'h.md',
        parentAnchor: null,
        headingSlug: 's',
        headingText: 'S',
        headingLevel: 2,
        contentHash: 'hash',
        lineStart: 3,
        lineEnd: 7,
      });
      expect(record).not.toHaveProperty('contentHash');
    });

    it('the body is as authored — the XML tag is an edge, not an expansion', async () => {
      await writePage(
        'pages',
        'm.md',
        [
          '# Top',
          '',
          '<!-- anchor: abcdef12 -->',
          '## Section',
          '',
          'Prose with <single_element type="widget" slug="flow"/> inside.',
          '',
          'And a link to @other.md#abcdef01 as well.',
          '',
        ].join('\n'),
      );
      indexSection({ rootId: 'pages', anchor: 'abcdef12', page: 'm.md', heading: 'Section', start: 3, end: 9 });
      const c = core([pagesRoot()]);

      const section = one(await c.getSections({ anchors: ['abcdef12'] }));

      expect(section.body).toContain('<single_element type="widget" slug="flow"/>');
      expect(section.rootId).toBe('pages');
      expect(section.page_path).toBe('m.md');
      /**
       * 0.2.16 — and NO `edges`, precisely because the body arrived. The tag is
       * in the prose the caller now holds; shipping a parsed copy of it beside
       * the copy it came from is the duplication the release removed.
       */
      expect(section.truncated).toBeUndefined();
      expect(section).not.toHaveProperty('edges');
    });

    /**
     * The other half of the same rule: what a caller gets INSTEAD of the body.
     *
     * The section here embeds a tag and links a page, then gets cut by the
     * budget. The edges must describe the WHOLE section — they are parsed
     * before the cut, not from the fragment that survived it — so a meta-only
     * item still names everything its section points at.
     */
    it('a cut item carries the edges of the whole section, as identifiers only', async () => {
      const big = 'x'.repeat(80_000);
      await writePage(
        'pages',
        'edges.md',
        [
          '# Top',
          '',
          '<!-- anchor: aaaaaa11 -->',
          '## One',
          '',
          big,
          '',
          '<!-- anchor: bbbbbb22 -->',
          '## Two',
          '',
          'Prose with <single_element type="widget" slug="flow"/> inside.',
          '',
          'And a link to @other.md#abcdef01 as well.',
          '',
          big,
          '',
        ].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'edges.md');
      const c = core([pagesRoot()]);

      const result = await c.getSections({ anchors: ['aaaaaa11', 'bbbbbb22'] });

      const cut = result.results[1] as SectionResultItem;
      expect(cut).toMatchObject({ anchor: 'bbbbbb22', truncated: true });
      expect(cut.body).toBeUndefined();
      expect(cut.edges!.entityEmbeds).toContainEqual({
        tagType: 'single_element',
        type: 'widget',
        slug: 'flow',
      });
      // 0.2.89 — the shared `@`-link parser captures the canonical anchor id
      // (`[a-z0-9]{6,12}`), so a hex anchor is just one valid spelling of it.
      expect(cut.edges!.pageLinks).toContainEqual({
        rootId: 'pages',
        path: 'other.md',
        anchor: 'abcdef01',
      });
      // Identifiers ONLY: `raw` was a substring of a body this item no longer
      // has, and `line` addressed nothing — no writer takes a line number.
      for (const edge of [...cut.edges!.entityEmbeds, ...cut.edges!.pageLinks, ...cut.edges!.sectionRefs]) {
        expect(edge).not.toHaveProperty('raw');
        expect(edge).not.toHaveProperty('line');
      }
    });

    /**
     * Stripping `raw`/`line` made repeated references indistinguishable, so they
     * had to stop being repeated. Two mentions of one anchor were once two facts
     * ("referenced here, and here"); as bare identifiers they are one fact billed
     * twice — against the budget of the very response the edges exist to rescue.
     */
    it('collapses exact duplicate edges — the same target named twice is one edge', async () => {
      const big = 'x'.repeat(80_000);
      await writePage(
        'pages',
        'dupes.md',
        [
          '# Top',
          '',
          '<!-- anchor: aaaaaa11 -->',
          '## One',
          '',
          big,
          '',
          '<!-- anchor: bbbbbb22 -->',
          '## Two',
          '',
          'Once: <single_element type="widget" slug="flow"/> and @other.md#abcdef01.',
          '',
          'Again: <single_element type="widget" slug="flow"/> and @other.md#abcdef01.',
          '',
          big,
          '',
        ].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'dupes.md');
      const c = core([pagesRoot()]);

      const result = await c.getSections({ anchors: ['aaaaaa11', 'bbbbbb22'] });
      const cut = result.results[1] as SectionResultItem;
      expect(cut.truncated).toBe(true);

      const embeds = cut.edges!.entityEmbeds.filter((e) => e.slug === 'flow' && e.type === 'widget');
      expect(embeds).toHaveLength(1);
      const links = cut.edges!.pageLinks.filter((l) => l.path === 'other.md');
      expect(links).toHaveLength(1);
    });

    /**
     * The regression that a code review caught and this suite did not.
     *
     * The indexer computes `line_start`/`line_end` against
     * `PagesService.read(...).body` — gray-matter has already removed the
     * frontmatter. Reading the RAW file and slicing it by those numbers shifts
     * every section down by the height of the frontmatter block. The original
     * test wrote a page with no frontmatter, so the offset was zero and the bug
     * was invisible.
     */
    it('is not shifted by frontmatter', async () => {
      const frontmatter = ['---', 'title: Shifted', 'order: 3', 'tags: [a, b]', '---', ''];
      const body = [
        '# Top',
        '',
        '<!-- anchor: aaaaaa11 -->',
        '## First',
        '',
        'FIRST SECTION BODY',
        '',
        '<!-- anchor: bbbbbb22 -->',
        '## Second',
        '',
        'SECOND SECTION BODY',
        '',
      ];
      await writePage('pages', 'fm.md', [...frontmatter, ...body].join('\n'));
      await indexPageLikeTheIndexer('pages', 'pages', 'fm.md');
      const c = core([pagesRoot()]);

      const second = one(await c.getSections({ anchors: ['bbbbbb22'] }));

      expect(second.body).toContain('SECOND SECTION BODY');
      // The precise symptom: slicing the raw file drags in the previous
      // section's text (and its heading) instead of this one's.
      expect(second.body).not.toContain('FIRST SECTION BODY');
      expect(second.body).not.toContain('## Second');
    });

    it('search hits on a page with frontmatter still resolve to the right anchor', async () => {
      await writePage(
        'pages',
        'fm2.md',
        ['---', 'title: X', '---', '', '# Top', '', '<!-- anchor: cccccc33 -->', '## S', '', 'needle', ''].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'fm2.md');
      const c = core([pagesRoot()]);

      const result = await c.searchPages({ query: 'needle', mode: 'hits' });
      if (result.mode !== 'hits') throw new Error('expected hit mode');

      // A hit whose line is measured in raw-file coordinates falls outside the
      // section's range and comes back as a bare line hit with no anchor.
      expect(result.items[0]).toMatchObject({ kind: 'section', anchor: 'cccccc33' });
    });

    /**
     * 0.2.5 — the failure is per-ITEM, which is the property that makes a batch
     * worth calling. Before, one bad anchor threw and the caller lost every
     * good section it had asked for in the same call, so the safe move was to
     * go back to one call per anchor — exactly the N+1 this operation removes.
     */
    it('an unknown anchor fails its own item while the rest still come back with bodies', async () => {
      await writePage(
        'pages',
        'mix.md',
        ['# Top', '', '<!-- anchor: aaaaaa11 -->', '## Real', '', 'REAL BODY', ''].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'mix.md');
      const c = core([pagesRoot()]);

      const result = await c.getSections({ anchors: ['nosuchan', 'aaaaaa11'] });

      expect(result.results).toHaveLength(2);
      expect(result.results[0]).toMatchObject({ anchor: 'nosuchan', code: 'SECTION_NOT_FOUND' });
      expect(result.results[1]).toMatchObject({ anchor: 'aaaaaa11' });
      expect((result.results[1] as SectionResultItem).body).toContain('REAL BODY');
    });

    it('returns items in input order, after silently de-duplicating', async () => {
      await writePage(
        'pages',
        'ord.md',
        [
          '# Top',
          '',
          '<!-- anchor: aaaaaa11 -->',
          '## First',
          '',
          'ONE',
          '',
          '<!-- anchor: bbbbbb22 -->',
          '## Second',
          '',
          'TWO',
          '',
        ].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'ord.md');
      const c = core([pagesRoot()]);

      // Asked out of page order, with a repeat: the answer follows the CALLER's
      // order, not the page's, and the duplicate collapses onto its first slot.
      const result = await c.getSections({ anchors: ['bbbbbb22', 'aaaaaa11', 'bbbbbb22'] });

      expect(result.results.map((i) => i.anchor)).toEqual(['bbbbbb22', 'aaaaaa11']);
    });

    it('refuses an empty or over-long anchors[] with the limit it enforces', async () => {
      const c = core([pagesRoot()]);

      // The limit is the ONLY valve on the request side — this operation does
      // not paginate — so the refusal has to state it rather than just say no.
      await expect(c.getSections({ anchors: [] })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        message: expect.stringContaining(String(MAX_ANCHORS_PER_CALL)),
      });
      await expect(
        c.getSections({ anchors: Array.from({ length: MAX_ANCHORS_PER_CALL + 1 }, (_, i) => `a${i}`) }),
      ).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        message: expect.stringContaining(String(MAX_ANCHORS_PER_CALL)),
      });
    });

    /**
     * The budget cut has to be a FUNCTION of the input order, or a caller
     * cannot act on it: the documented remedy is "retry with a smaller subset",
     * which is only sound if the same call cuts in the same place every time.
     */
    it('cuts deterministically — same input order, same meta-only items', async () => {
      const big = 'x'.repeat(60_000);
      await writePage(
        'pages',
        'big.md',
        [
          '# Top',
          '',
          '<!-- anchor: aaaaaa11 -->',
          '## One',
          '',
          big,
          '',
          '<!-- anchor: bbbbbb22 -->',
          '## Two',
          '',
          big,
          '',
          '<!-- anchor: cccccc33 -->',
          '## Three',
          '',
          big,
          '',
        ].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'big.md');
      const c = core([pagesRoot()]);

      const anchors = ['aaaaaa11', 'bbbbbb22', 'cccccc33'];
      const first = await c.getSections({ anchors });
      const second = await c.getSections({ anchors });

      expect(first.truncated).toBe(true);
      expect(first.message).toBeTruthy();
      const cut = (r: typeof first): string[] =>
        r.results.filter((i) => 'heading_text' in i && i.body === undefined).map((i) => i.anchor);
      expect(cut(first)).toEqual(cut(second));
      expect(cut(first).length).toBeGreaterThan(0);

      // Degraded, not dropped: a caller can still see WHAT it did not get.
      // Dropping would be indistinguishable from "that anchor does not exist".
      expect(first.results).toHaveLength(3);
      for (const item of first.results.filter((i) => 'heading_text' in i && i.body === undefined)) {
        // Meta-only keeps identity, heading and edges — and no line coordinates.
        expect(item).toMatchObject({ truncated: true, anchor: expect.any(String), heading_text: expect.any(String) });
        expect(item).not.toHaveProperty('line_start');
        expect(item).not.toHaveProperty('line_end');
        // The edges are what the item has INSTEAD of its body — the only view
        // left of what this section points at.
        expect((item as SectionResultItem).edges).toBeDefined();
      }
      // The first item keeps a body even though it alone exceeds the budget —
      // otherwise a one-anchor call has no answer AND no smaller subset to ask.
      expect((first.results[0] as SectionResultItem).body).toBeTruthy();
    });

    /**
     * 0.2.84 — `includeSubtree` widens the SET of items, not the parent's body.
     * The child comes back as a sibling item directly behind its parent, the
     * parent's body stops before the first child heading, and a sibling
     * section is not expanded (the subtree ends at the next same-or-shallower
     * heading).
     */
    it('[ac:ac-get-sections-z-includesubtree-true-zw] [ac:ac-item-sekcji-nadrzednej-przy-includesu] [ac:ac-item-pochodzacy-z-rozwiniecia-poddrze] a subtree comes back as separate items, one per section, in document order behind its parent', async () => {
      await writePage(
        'pages',
        'tree.md',
        [
          '# Top',
          '',
          '<!-- anchor: aaaaaa11 -->',
          '## Parent',
          '',
          'PARENT BODY',
          '',
          '<!-- anchor: bbbbbb22 -->',
          '### Child',
          '',
          'CHILD BODY',
          '',
          '<!-- anchor: dddddd44 -->',
          '#### Grand',
          '',
          'GRAND BODY',
          '',
          '<!-- anchor: cccccc33 -->',
          '## Sibling',
          '',
          'SIBLING BODY',
          '',
        ].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'tree.md');
      const c = core([pagesRoot()]);

      const result = await c.getSections({ anchors: ['aaaaaa11'], includeSubtree: true });

      // [ac:ac-poddrzewo-wraca-w-kolejnosci-dokument] — document order, directly behind the parent.
      expect(result.results.map((i) => i.anchor)).toEqual(['aaaaaa11', 'bbbbbb22', 'dddddd44']);
      const [parent, child, grand] = result.results as SectionResultItem[];
      // [ac:ac-item-sekcji-nadrzednej-przy-includesu] — the parent carries ONLY its own body.
      expect(parent!.body).toContain('PARENT BODY');
      expect(parent!.body).not.toContain('CHILD BODY');
      expect(parent!.body).not.toContain('bbbbbb22');
      expect(child!.body).toContain('CHILD BODY');
      expect(child!.body).not.toContain('GRAND BODY');
      expect(grand!.body).toContain('GRAND BODY');
      // [ac:ac-item-pochodzacy-z-rozwiniecia-poddrze] — an expanded item has the
      // full shape of a requested one and no marker of where it came from.
      expect(child).toMatchObject({
        anchor: 'bbbbbb22',
        rootId: 'pages',
        page_path: 'tree.md',
        heading_text: 'Child',
        heading_level: 3,
      });
      expect(Object.keys(child!).sort()).toEqual(Object.keys(parent!).sort());
      expect(result.truncated).toBeUndefined();

      // Without the flag: the same parent, the same own body — the flag never
      // changes what an item's body is, only how many items there are.
      const bare = await c.getSections({ anchors: ['aaaaaa11'] });
      expect(bare.results).toHaveLength(1);
      expect((bare.results[0] as SectionResultItem).body).toBe(parent!.body);
    });

    /**
     * 0.2.102 (M39 addressing rule) — the anchor is a full address and the body
     * is in the same response, so no item carries a line coordinate: not a
     * requested one, not an expanded one. The index keeps its range columns —
     * the write side edits by them — and they are untouched by this.
     */
    it('[ac:ac-item-pochodzacy-z-rozwiniecia-poddrze] items carry no line_start/line_end, requested or expanded, while the index keeps its range', async () => {
      await writePage(
        'pages',
        'range.md',
        ['# Top', '', '<!-- anchor: aaaaaa11 -->', '## Parent', '', 'P', '', '<!-- anchor: bbbbbb22 -->', '### Child', '', 'C', ''].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'range.md');
      const indexed = db.prepare('SELECT line_end FROM section_index WHERE anchor = ?').get('aaaaaa11') as { line_end: number };
      const c = core([pagesRoot()]);

      const [parent, child] = (await c.getSections({ anchors: ['aaaaaa11'], includeSubtree: true })).results as SectionResultItem[];

      for (const item of [parent!, child!]) {
        expect(item).not.toHaveProperty('line_start');
        expect(item).not.toHaveProperty('line_end');
      }
      expect(Object.keys(child!).sort()).toEqual(Object.keys(parent!).sort());
      expect(indexed.line_end).toBeGreaterThan(0);
    });

    /**
     * De-duplication is GLOBAL and first-occurrence-wins. An anchor that is
     * both requested and inside another requested anchor's subtree is one
     * item, at its own input position — not at the expansion's.
     */
    it('[ac:ac-anchor-rodzica-i-anchor-jego-dziecka] a parent and its child both requested yield exactly one item each', async () => {
      await writePage(
        'pages',
        'both.md',
        ['# Top', '', '<!-- anchor: aaaaaa11 -->', '## Parent', '', 'P', '', '<!-- anchor: bbbbbb22 -->', '### Child', '', 'C', '', '<!-- anchor: cccccc33 -->', '### Other', '', 'O', ''].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'both.md');
      const c = core([pagesRoot()]);

      const result = await c.getSections({ anchors: ['aaaaaa11', 'bbbbbb22'], includeSubtree: true });

      // The explicit anchors keep their input order and the parent's subtree
      // is spliced in behind the parent — minus the child, which is an explicit
      // anchor of its own and sits at ITS position, after the expansion.
      expect(result.results.map((i) => i.anchor)).toEqual(['aaaaaa11', 'cccccc33', 'bbbbbb22']);
      expect(result.results.every((i) => !('error' in i))).toBe(true);
      expect((result.results[2] as SectionResultItem).body).toContain('C');
    });

    it('[ac:ac-anchor-pochloniety-rozwinieciem-inneg] an anchor absorbed by another\'s expansion sits at its first position in anchors[], so the subtree is not contiguous', async () => {
      await writePage(
        'pages',
        'order.md',
        ['# Top', '', '<!-- anchor: aaaaaa11 -->', '## Parent', '', 'P', '', '<!-- anchor: bbbbbb22 -->', '### Child', '', 'C', '', '<!-- anchor: cccccc33 -->', '### Other', '', 'O', ''].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'order.md');
      const c = core([pagesRoot()]);

      const result = await c.getSections({ anchors: ['bbbbbb22', 'aaaaaa11'], includeSubtree: true });

      // The child keeps position 0; the parent's expansion skips it and only
      // adds the sibling it did not already cover.
      expect(result.results.map((i) => i.anchor)).toEqual(['bbbbbb22', 'aaaaaa11', 'cccccc33']);
    });

    /**
     * Valve 2 — the item ceiling. Structural: decided from the index before a
     * body is read, cut to a PREFIX of the output order, and its `message` is
     * the ceiling's, not the budget's: the anchors past the cut are invisible
     * to the caller, so "retry with fewer" would name a call that returns the
     * same thing.
     */
    it('[ac:ac-rozwiniecie-dajace-wiecej-niz-50-item] [ac:ac-przy-ucieciu-sufitem-liczby-itemow-ko] [ac:ac-message-przy-ucieciu-sufitem-liczby-i] an expansion past the ceiling comes back as the first 50 items in output order, with the ceiling named', async () => {
      const lines = ['# Top', '', '<!-- anchor: aaaaaa11 -->', '## Parent', '', 'P', ''];
      for (let i = 1; i <= 60; i++) {
        const anchor = `child${String(i).padStart(3, '0')}`;
        lines.push(`<!-- anchor: ${anchor} -->`, `### Child ${i}`, '', `BODY ${i}`, '');
      }
      await writePage('pages', 'many.md', lines.join('\n'));
      await indexPageLikeTheIndexer('pages', 'pages', 'many.md');
      const c = core([pagesRoot()]);

      const result = await c.getSections({ anchors: ['nosuch01', 'aaaaaa11'], includeSubtree: true });

      expect(result.results).toHaveLength(50);
      // The error item took a slot: it counts toward the ceiling like any other.
      expect(result.results[0]).toMatchObject({ anchor: 'nosuch01', code: 'SECTION_NOT_FOUND' });
      expect(result.results[1]!.anchor).toBe('aaaaaa11');
      expect(result.results.slice(2).map((i) => i.anchor)).toEqual(
        Array.from({ length: 48 }, (_, i) => `child${String(i + 1).padStart(3, '0')}`),
      );
      // [ac:ac-przy-ucieciu-sufitem-liczby-itemow-ko]
      expect(result.truncated).toBe(true);
      // [ac:ac-message-przy-ucieciu-sufitem-liczby-i] — names the ceiling,
      // points at get_page_outline, never at a smaller anchors[].
      expect(result.message).toContain('50');
      expect(result.message).toContain('get_page_outline');
      expect(result.message).not.toContain('smaller subset');
      // Nothing that survived was degraded: the cut was by count, not by size.
      for (const item of result.results.slice(1)) expect((item as SectionResultItem).body).toBeTruthy();
    });

    /**
     * The ceiling seats every EXPLICIT anchor before the expansion fills the
     * rest. A plain prefix of the output order would let one large subtree push
     * a later requested anchor out with no error item — an anchor the caller
     * named, can see missing, and is told not to retry for.
     */
    it('an explicit anchor requested AFTER a large expansion keeps its item; only the expansion is cut', async () => {
      const lines = ['# Top', '', '<!-- anchor: aaaaaa11 -->', '## Parent', '', 'P', ''];
      for (let i = 1; i <= 60; i++) {
        const anchor = `child${String(i).padStart(3, '0')}`;
        lines.push(`<!-- anchor: ${anchor} -->`, `### Child ${i}`, '', `BODY ${i}`, '');
      }
      lines.push('<!-- anchor: cccccc33 -->', '## Other', '', 'O', '');
      await writePage('pages', 'seated.md', lines.join('\n'));
      await indexPageLikeTheIndexer('pages', 'pages', 'seated.md');
      const c = core([pagesRoot()]);

      const result = await c.getSections({ anchors: ['aaaaaa11', 'cccccc33', 'nosuch01'], includeSubtree: true });

      expect(result.results).toHaveLength(50);
      expect(result.truncated).toBe(true);
      const anchors = result.results.map((i) => i.anchor);
      // Output order is kept: the parent, 47 of its children, then the two
      // explicit anchors that came after it in `anchors[]` — one of them an
      // error item, which is still an item the caller asked for.
      expect(anchors[0]).toBe('aaaaaa11');
      expect(anchors.slice(1, 48)).toEqual(Array.from({ length: 47 }, (_, i) => `child${String(i + 1).padStart(3, '0')}`));
      expect(anchors.slice(48)).toEqual(['cccccc33', 'nosuch01']);
      expect(result.results[49]).toMatchObject({ anchor: 'nosuch01', code: 'SECTION_NOT_FOUND' });
    });

    /**
     * An explicit anchor met inside another's expansion is skipped TOGETHER
     * WITH ITS SUBTREE: its descendants belong behind its own item. Walking
     * past it would put a grandchild in front of the requested child, and a
     * reader placing items by `heading_level` and position would hang it off
     * the wrong parent.
     */
    it('a requested child inside a requested parent brings its own descendants behind ITSELF, not behind the parent', async () => {
      await writePage(
        'pages',
        'grandchild.md',
        [
          '# Top', '',
          '<!-- anchor: aaaaaa11 -->', '## A', '', 'A', '',
          '<!-- anchor: bbbbbb22 -->', '### B', '', 'B', '',
          '<!-- anchor: cccccc33 -->', '#### C', '', 'C', '',
          '<!-- anchor: dddddd44 -->', '### D', '', 'D', '',
        ].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'grandchild.md');
      const c = core([pagesRoot()]);

      const result = await c.getSections({ anchors: ['aaaaaa11', 'bbbbbb22'], includeSubtree: true });

      // A's expansion: skip B and everything under it (C), keep D. Then B's
      // own item, and its expansion: C.
      expect(result.results.map((i) => i.anchor)).toEqual(['aaaaaa11', 'dddddd44', 'bbbbbb22', 'cccccc33']);

      // The mirror: [child, parent] — the child and its subtree first, the
      // parent's expansion then contributes only what is not under the child.
      const mirrored = await c.getSections({ anchors: ['bbbbbb22', 'aaaaaa11'], includeSubtree: true });
      expect(mirrored.results.map((i) => i.anchor)).toEqual(['bbbbbb22', 'cccccc33', 'aaaaaa11', 'dddddd44']);
    });

    /**
     * A page the index knows but the disk no longer has is a per-item error,
     * not a failed batch — and with expansion every slot on that page is one.
     */
    it('a page missing from disk yields an error item per section on it, and the rest of the batch still answers', async () => {
      await writePage(
        'pages',
        'gone.md',
        ['# Top', '', '<!-- anchor: aaaaaa11 -->', '## Parent', '', 'P', '', '<!-- anchor: bbbbbb22 -->', '### Child', '', 'C', ''].join('\n'),
      );
      await writePage('pages', 'here.md', ['# Top', '', '<!-- anchor: cccccc33 -->', '## Here', '', 'H', ''].join('\n'));
      await indexPageLikeTheIndexer('pages', 'pages', 'gone.md');
      await indexPageLikeTheIndexer('pages', 'pages', 'here.md');
      await fs.rm(path.join(cwd, 'pages', 'gone.md'));
      const c = core([pagesRoot()]);

      const result = await c.getSections({ anchors: ['aaaaaa11', 'cccccc33'], includeSubtree: true });

      expect(result.results.map((i) => i.anchor)).toEqual(['aaaaaa11', 'bbbbbb22', 'cccccc33']);
      expect(result.results[0]).toMatchObject({ anchor: 'aaaaaa11', code: 'PAGE_NOT_FOUND' });
      expect(result.results[1]).toMatchObject({ anchor: 'bbbbbb22', code: 'PAGE_NOT_FOUND' });
      expect((result.results[2] as SectionResultItem).body).toContain('H');
      expect(result.truncated).toBeUndefined();
    });

    it('the ceiling bites before the budget, and the message carries both remedies', async () => {
      const big = 'z'.repeat(70_000);
      const lines = ['# Top', '', '<!-- anchor: aaaaaa11 -->', '## Parent', '', big, ''];
      for (let i = 1; i <= 55; i++) {
        const anchor = `child${String(i).padStart(3, '0')}`;
        lines.push(`<!-- anchor: ${anchor} -->`, `### Child ${i}`, '', i === 1 ? big : `BODY ${i}`, '');
      }
      await writePage('pages', 'cap-budget.md', lines.join('\n'));
      await indexPageLikeTheIndexer('pages', 'pages', 'cap-budget.md');
      const c = core([pagesRoot()]);

      const result = await c.getSections({ anchors: ['aaaaaa11'], includeSubtree: true });

      expect(result.results).toHaveLength(50);
      // The first item survives both cuts; degradation starts at item two.
      expect((result.results[0] as SectionResultItem).body).toBeTruthy();
      expect((result.results[1] as SectionResultItem).body).toBeUndefined();
      expect((result.results[1] as SectionResultItem).truncated).toBe(true);
      expect(result.message!.indexOf('item ceiling')).toBeLessThan(result.message!.indexOf('response budget'));
      expect(result.message).toContain('smaller subset');
    });

    /**
     * `edges` describe the OWN body. A child's tag comes back on the child's
     * item — through the prose scan AND through the `section_entity_link`
     * augmentation, which the indexer fills from the OWN body (2.0.0).
     */
    it('[ac:ac-edges-ucietego-itemu-sa-liczone-z-pel] a cut parent reports the edges of its own body only, never its children\'s', async () => {
      const big = 'x'.repeat(80_000);
      await writePage(
        'pages',
        'own-edges.md',
        [
          '# Top',
          '',
          '<!-- anchor: dddddd44 -->',
          '## Lead',
          '',
          big,
          '',
          '<!-- anchor: aaaaaa11 -->',
          '## Parent',
          '',
          'Own <single_element type="widget" slug="mine"/> here.',
          '',
          big,
          '',
          '<!-- anchor: bbbbbb22 -->',
          '### Child',
          '',
          'Child <single_element type="widget" slug="theirs"/> and a link to @other.md#abcdef01.',
          '',
        ].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'own-edges.md');
      // The link table as the indexer writes it (2.0.0): each row's links come
      // from its OWN body, so the child's entity is on the child's row only.
      const link = db.prepare('INSERT INTO section_entity_link (rootId, anchor, entity_type, entity_slug) VALUES (?, ?, ?, ?)');
      link.run('pages', 'aaaaaa11', 'widget', 'mine');
      link.run('pages', 'bbbbbb22', 'widget', 'theirs');
      const c = core([pagesRoot()]);

      const result = await c.getSections({ anchors: ['dddddd44', 'aaaaaa11'], includeSubtree: true });

      const parent = result.results[1] as SectionResultItem;
      expect(parent.truncated).toBe(true);
      expect(parent.body).toBeUndefined();
      expect(parent.edges!.entityEmbeds.map((e) => e.slug)).toEqual(['mine']);
      expect(parent.edges!.pageLinks).toEqual([]);
      const child = result.results[2] as SectionResultItem;
      expect(child.edges!.entityEmbeds.map((e) => e.slug)).toEqual(['theirs']);
      expect(child.edges!.pageLinks).toEqual([{ rootId: 'pages', path: 'other.md', anchor: 'abcdef01' }]);
    });

    /**
     * The outline's `size` and the item's body are ONE granularity at either
     * setting of the flag — the measurement before fetching has no hole for
     * the expanded case.
     */
    it('get_page_outline.size equals the byte length of the get_sections body at either setting of includeSubtree', async () => {
      await writePage(
        'pages',
        'measure.md',
        ['# Top', '', '<!-- anchor: aaaaaa11 -->', '## Parent', '', 'Parent prose, zażółć.', '', '<!-- anchor: bbbbbb22 -->', '### Child', '', 'Child prose.', ''].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'measure.md');
      const c = core([pagesRoot()]);

      const outline = await c.getPageOutline({ rootId: 'pages', path: 'measure.md' });
      const sizes = new Map<string, number>();
      const walk = (nodes: typeof outline.sections) => {
        for (const n of nodes) {
          sizes.set(n.anchor, n.size);
          if (n.children) walk(n.children);
        }
      };
      walk(outline.sections);

      for (const includeSubtree of [false, true]) {
        const result = await c.getSections({ anchors: ['aaaaaa11', 'bbbbbb22'], includeSubtree });
        for (const item of result.results as SectionResultItem[]) {
          expect(Buffer.byteLength(item.body!, 'utf8')).toBe(sizes.get(item.anchor));
        }
      }
    });

    /**
     * Rows left behind by a root that is no longer registered take their whole
     * page down together: every anchor on it is an error item, and there is no
     * subtree to expand. (2.1.8: every registered page root is indexed, so the
     * only way to lose a page's index is to lose its root.)
     */
    it('rows of a root no longer registered produce per-item errors, and nothing to expand', async () => {
      await writePage(
        'pages',
        'gone.md',
        ['# Top', '', '<!-- anchor: aaaaaa11 -->', '## Parent', '', 'P', '', '<!-- anchor: bbbbbb22 -->', '### Child', '', 'C', ''].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'gone.md');
      // Same rows, but `pages` is no longer a registered root.
      const c = core([notesRoot()]);

      const result = await c.getSections({ anchors: ['aaaaaa11'], includeSubtree: true });

      expect(result.results).toHaveLength(1);
      expect(result.results.every((i) => 'error' in i)).toBe(true);
    });

    /**
     * One anchor whose body alone overruns the budget. The item is text-
     * truncated rather than emptied, and the instruction for what to do about it
     * has to reach the caller: the item shape lost `truncationHint` in 0.2.5, so
     * the envelope is the only place left for it. A silent `truncated: true`
     * with no top-level flag reads as "nothing was cut" to anything branching on
     * the envelope.
     */
    it('a text-truncated body still reports the cut and its remedy on the envelope', async () => {
      await writePage(
        'pages',
        'huge.md',
        [
          '# Top',
          '',
          '<!-- anchor: eeeeee55 -->',
          '## Big',
          '',
          'z'.repeat(130_000),
          '',
          'A tag past the cut: <single_element type="widget" slug="flow"/>',
          '',
        ].join('\n'),
      );
      await indexPageLikeTheIndexer('pages', 'pages', 'huge.md');
      const c = core([pagesRoot()]);

      const result = await c.getSections({ anchors: ['eeeeee55'] });

      const item = result.results[0] as SectionResultItem;
      expect(item.truncated).toBe(true);
      expect(item.body).toBeTruthy(); // never a dead end — a usable prefix survives
      /**
       * 0.2.16 — body AND edges, which is the case that proves the rule keys on
       * `truncated` rather than on a missing `body`. The tag below lives past
       * the clip: the prose the caller holds cannot show it, so the edges are
       * the only thing that can.
       */
      expect(item.edges!.entityEmbeds).toContainEqual({
        tagType: 'single_element',
        type: 'widget',
        slug: 'flow',
      });
      expect(item.body).not.toContain('single_element');
      expect(result.truncated).toBe(true);
      // The remedy has to be one the caller can actually run. It used to offer
      // "the page window with get_page" first — but a section only ever lives on
      // a section-indexed root, and that is exactly where get_page refuses a
      // `range`, so the page-window half was dead on every input that can reach
      // this line. Narrowing to a child section is what remains true.
      expect(result.message).toContain('get_page_outline');
      expect(result.message).toContain('get_sections');
      // Still no `get_page`: matched as a CALL, since `get_page_outline` shares the
      // prefix and a bare substring check would now pass for the wrong reason.
      expect(result.message).not.toMatch(/get_page\(/);
    });
  });

  it('get_page_outline measures each section before anything is fetched', async () => {
    await writePage('pages', 'm.md', ['# Top', '', '<!-- anchor: abcdef12 -->', '## S', '', 'exactly this', ''].join('\n'));
    indexSection({ rootId: 'pages', anchor: 'abcdef12', page: 'm.md', heading: 'S', start: 3, end: 7 });
    const c = core([pagesRoot()]);

    const outline = await c.getPageOutline({ rootId: 'pages', path: 'm.md' });

    expect(outline.sections).toHaveLength(1);
    expect(outline.sections[0]!.size).toBeGreaterThan(0);
    expect(outline.sections[0]!.anchor).toBe('abcdef12');
  });

  describe('get_page_outline — frontmatter and preamble on the envelope (2.1.6)', () => {
    it('[ac:ac-frontmatter-fields-w-odpowiedzi-get-p] [ac:ac-get-page-outline-dla-strony-z-preambu] carries ALL parsed frontmatter keys with the block size, and the preamble size', async () => {
      const fm = '---\ntitle: Snapshots\nstatus: draft\nowners: [a, b]\n---\n';
      await writePage('pages', 'm.md', `${fm}Intro.\n\n<!-- anchor: abcdef12 -->\n## S\n\nbody\n`);
      await indexPageLikeTheIndexer('pages', 'pages', 'm.md');
      const outline = await core([pagesRoot()]).getPageOutline({ rootId: 'pages', path: 'm.md' });
      expect(outline.frontmatter).toEqual({
        fields: { title: 'Snapshots', status: 'draft', owners: ['a', 'b'] },
        size: fm.length,
      });
      expect(outline.preamble).toEqual({ size: 'Intro.\n\n'.length });
      expect(outline.sections.map((n) => n.anchor)).toEqual(['abcdef12']);
    });

    it('[ac:ac-przy-bledzie-skladni-yaml-frontmatter-2] a YAML syntax error leaves size without fields — the outline still answers', async () => {
      const fm = '---\ntitle: [unclosed\n---\n';
      await writePage('pages', 'm.md', `${fm}<!-- anchor: abcdef12 -->\n## S\n\nbody\n`);
      indexSection({ rootId: 'pages', anchor: 'abcdef12', page: 'm.md', heading: 'S', start: 1, end: 4 });
      const outline = await core([pagesRoot()]).getPageOutline({ rootId: 'pages', path: 'm.md' });
      expect(outline.frontmatter).toEqual({ size: fm.length });
      expect(outline).not.toHaveProperty('preamble');
      expect(outline.sections).toHaveLength(1);
    });

    it('[ac:ac-przy-cieciu-budzetowym-drzewa-get-pag] the frontmatter is never cut: a cut tree still ships every key', async () => {
      const keys = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, `v${i}`]));
      const fm = `---\n${Object.entries(keys).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n`;
      const count = Math.ceil(DEFAULT_BUDGET_CHARS / 40) + 50;
      const lines: string[] = [];
      for (let i = 0; i < count; i++) lines.push(`<!-- anchor: s${String(i).padStart(7, '0')} -->`, `## Section ${i}`, '');
      await writePage('pages', 'big.md', fm + lines.join('\n'));
      await indexPageLikeTheIndexer('pages', 'pages', 'big.md');
      const outline = await core([pagesRoot()]).getPageOutline({ rootId: 'pages', path: 'big.md' });
      expect(outline.truncated).toBe(true);
      expect(outline.sections.length).toBeLessThan(count);
      expect(outline.frontmatter!.fields).toEqual(keys);
    });

    it('[ac:ac-uciety-outline-jest-prefiksem-drzewa] a cut outline is a PREFIX of the tree — no node without its parent — and its message offers no smaller retry', async () => {
      const lines: string[] = [];
      const count = Math.ceil(DEFAULT_BUDGET_CHARS / 60);
      for (let i = 0; i < count; i++) {
        lines.push(`<!-- anchor: p${String(i).padStart(7, '0')} -->`, `## Parent ${i}`, '', 'p', '');
        lines.push(`<!-- anchor: c${String(i).padStart(7, '0')} -->`, `### Child ${i}`, '', 'c', '');
      }
      const content = lines.join('\n');
      await writePage('pages', 'tree.md', content);
      // Indexed WITH parents, the way the indexer records them.
      const all = content.split('\n');
      const stack: Array<{ anchor: string; level: number }> = [];
      const documentOrder: string[] = [];
      for (const sec of parseSections(content, { frontmatter: false }).sections) {
        if (!sec.anchor) continue;
        while (stack.length && stack[stack.length - 1]!.level >= sec.level) stack.pop();
        indexSection({
          rootId: 'pages',
          anchor: sec.anchor,
          page: 'tree.md',
          heading: sec.heading,
          start: sec.startLine,
          end: sec.ownEndLine,
          level: sec.level,
          body: ownBodyOf(all, sec),
          parent: stack[stack.length - 1]?.anchor ?? null,
        });
        stack.push({ anchor: sec.anchor, level: sec.level });
        documentOrder.push(sec.anchor);
      }

      const outline = await core([pagesRoot()]).getPageOutline({ rootId: 'pages', path: 'tree.md' });

      expect(outline.truncated).toBe(true);
      // Every top-level node is a real top-level section: no child was promoted
      // to a root because its parent fell outside the answer.
      expect(outline.sections.every((n) => n.level === 2)).toBe(true);
      const preOrder: string[] = [];
      const walk = (nodes: typeof outline.sections) => {
        for (const n of nodes) {
          preOrder.push(n.anchor);
          for (const child of n.children ?? []) expect(child.anchor.slice(1)).toBe(n.anchor.slice(1));
          walk(n.children ?? []);
        }
      };
      walk(outline.sections);
      // A PREFIX of the document-order tree, not a sample of it.
      expect(preOrder.length).toBeLessThan(documentOrder.length);
      expect(preOrder).toEqual(documentOrder.slice(0, preOrder.length));
      expect(outline.message).toMatch(/PREFIX/);
      expect(outline.message).toMatch(/complete in itself/);
      expect(outline.message).toMatch(/get_sections/);
      // No smaller call is proposed: the operation has no narrowing parameter.
      expect(outline.message).not.toMatch(/get_page_outline\(/);
      expect(outline.message).not.toMatch(/(limit|offset|depth)\s*:/);
    });

    it('[ac:ac-get-page-outline-dla-strony-ktorej-fr] [ac:ac-get-page-outline-dla-strony-ktorej-fr-2] [ac:ac-odpowiedz-get-page-outline-dla-strony] [ac:ac-message-odpowiedzi-get-page-outline-d] a frontmatter over the budget alone ships whole, with sections: [] and a message pointing at get_page', async () => {
      const big = 'x'.repeat(DEFAULT_BUDGET_CHARS + 100);
      await writePage('pages', 'm.md', `---\nblob: ${big}\n---\n<!-- anchor: abcdef12 -->\n## S\n\nbody\n`);
      indexSection({ rootId: 'pages', anchor: 'abcdef12', page: 'm.md', heading: 'S', start: 1, end: 4 });
      const outline = await core([pagesRoot()]).getPageOutline({ rootId: 'pages', path: 'm.md' });
      expect(outline.frontmatter!.fields).toEqual({ blob: big });
      expect(outline.sections).toEqual([]);
      expect(outline.truncated).toBe(true);
      expect(outline.message).toMatch(/get_page\(/);
    });
  });

  /**
   * The tree is the operation. `parent_anchor` is the only carrier of the relation,
   * and DOCUMENT ORDER is the contract — not the anchor sort the flat listing used,
   * which shuffled a page into alphabetical nonsense.
   */
  it('[ac:ac-get-page-outline-zwraca-drzewo-naglow] nests by parent_anchor and emits in document order', async () => {
    await writePage(
      'pages',
      'tree.md',
      ['# Top', '', '## Alpha', '', 'a', '', '### Deep', '', 'd', '', '## Beta', '', 'b', ''].join('\n'),
    );
    indexSection({ rootId: 'pages', anchor: 'toptop01', page: 'tree.md', heading: 'Top', level: 1, start: 1, end: 14 });
    indexSection({ rootId: 'pages', anchor: 'zalpha01', page: 'tree.md', heading: 'Alpha', level: 2, start: 3, end: 10, parent: 'toptop01' });
    indexSection({ rootId: 'pages', anchor: 'adeep001', page: 'tree.md', heading: 'Deep', level: 3, start: 7, end: 10, parent: 'zalpha01' });
    indexSection({ rootId: 'pages', anchor: 'mbeta001', page: 'tree.md', heading: 'Beta', level: 2, start: 11, end: 14, parent: 'toptop01' });
    const c = core([pagesRoot()]);

    const outline = await c.getPageOutline({ rootId: 'pages', path: 'tree.md' });

    expect(outline.sections).toHaveLength(1);
    const top = outline.sections[0]!;
    expect(top.anchor).toBe('toptop01');
    // Alpha before Beta because the PAGE says so — `zalpha01` sorts after
    // `mbeta001`, so an anchor sort would have inverted them.
    expect(top.children!.map((n) => n.heading)).toEqual(['Alpha', 'Beta']);
    expect(top.children![0]!.children!.map((n) => n.heading)).toEqual(['Deep']);
    // A node is { anchor, heading, level, size } plus `children` only when it has any.
    expect(Object.keys(top).sort()).toEqual(['anchor', 'children', 'heading', 'level', 'size']);
    expect(Object.keys(top.children![1]!).sort()).toEqual(['anchor', 'heading', 'level', 'size']);
    expect(top.children![1]).toMatchObject({ anchor: 'mbeta001', heading: 'Beta', level: 2 });
  });

  /**
   * A leaf OMITS `children` rather than carrying `[]`. On a page of any size the
   * empty arrays are pure envelope weight spent saying "nothing here" — and the
   * envelope budget is the only valve this operation has.
   */
  it('a leaf omits `children` entirely — never an empty array', async () => {
    await writePage('pages', 'm.md', ['# Top', '', 'body', ''].join('\n'));
    indexSection({ rootId: 'pages', anchor: 'abcdef12', page: 'm.md', heading: 'Top', level: 1, start: 1, end: 4 });
    const c = core([pagesRoot()]);

    const node = (await c.getPageOutline({ rootId: 'pages', path: 'm.md' })).sections[0]!;

    expect(node).not.toHaveProperty('children');
    expect(node.children).toBeUndefined();
  });

  /**
   * Markdown allows level JUMPS (`##` -> `####`), so tree depth is not heading
   * level. Both facts are needed and both are reported: the nesting comes from
   * `parent_anchor`, the number comes from `heading_level`. (This is also why the
   * schema grew no `depth` column — a third carrier of the same information.)
   */
  it('a level jump nests one deep while `level` keeps the real number', async () => {
    await writePage('pages', 'jump.md', ['## Two', '', 't', '', '#### Four', '', 'f', ''].join('\n'));
    indexSection({ rootId: 'pages', anchor: 'twotwo01', page: 'jump.md', heading: 'Two', level: 2, start: 1, end: 8 });
    indexSection({ rootId: 'pages', anchor: 'fourfo01', page: 'jump.md', heading: 'Four', level: 4, start: 5, end: 8, parent: 'twotwo01' });
    const c = core([pagesRoot()]);

    const two = (await c.getPageOutline({ rootId: 'pages', path: 'jump.md' })).sections[0]!;

    expect(two.level).toBe(2);
    expect(two.children).toHaveLength(1);
    expect(two.children![0]!.level).toBe(4); // depth 1, level 4 — not the same number
  });

  /**
   * The envelope's `hash` is the page's FILE hash — byte for byte what `get_page`
   * returns and what `update_page` / `update_sections` compare `expectedHash`
   * against. Frontmatter included: hashing the gray-matter body instead would arm a
   * guard that fails on every page that has any.
   */
  it('[ac:ac-get-page-outline-niesie-hash-strony-w] carries the page file hash on the envelope', async () => {
    const body = ['---', 'title: M', '---', '# Top', '', '<!-- anchor: abcdef12 -->', '## S', '', 'body', ''].join('\n');
    await writePage('pages', 'm.md', body);
    indexSection({ rootId: 'pages', anchor: 'abcdef12', page: 'm.md', heading: 'S', start: 3, end: 7 });
    const c = core([pagesRoot()]);

    const outline = await c.getPageOutline({ rootId: 'pages', path: 'm.md' });

    expect(outline.hash).toBe(createHash('sha256').update(body, 'utf-8').digest('hex'));
    // On the ENVELOPE, beside the constant key — never on a node.
    expect(outline).toMatchObject({ rootId: 'pages', path: 'm.md' });
    expect(outline.sections[0]).not.toHaveProperty('hash');
    // One value, one name, across both channels — so it can be copied between them.
    expect(outline.hash).toBe((await c.getPage({ rootId: 'pages', path: 'm.md' })).hash);
  });

  /**
   * 0.2.59 — the hash is UNCONDITIONAL, and this is the case that proves it is not
   * merely usually present. Its `list_sections` ancestor omitted it whenever no page
   * was named; this operation always names one, so either there is a hash or there
   * is a refusal. A page with no headings at all is still a page.
   */
  it('carries the hash even for a page with no sections at all', async () => {
    const body = 'prose with no headings at all\n';
    await writePage('pages', 'bare.md', body);
    const c = core([pagesRoot()]);

    const outline = await c.getPageOutline({ rootId: 'pages', path: 'bare.md' });

    expect(outline.sections).toEqual([]);
    expect(outline.hash).toBe(createHash('sha256').update(body, 'utf-8').digest('hex'));
  });

  /**
   * The node is the page's shape, not a version of it. `section_index.content_hash`
   * is NORMALIZED, so beside a file hash it would read as something you could write
   * with — which it is not. It stays in the table, for M06's REST surface. Same for
   * `heading_path`: the hierarchy is the node's POSITION now.
   */
  it('[ac:ac-wezel-get-page-outline-nie-niesie-con] a node carries no section hash of any spelling, and no headingPath', async () => {
    await writePage('pages', 'm.md', ['# Top', '', '<!-- anchor: abcdef12 -->', '## S', '', 'body', ''].join('\n'));
    indexSection({ rootId: 'pages', anchor: 'abcdef12', page: 'm.md', heading: 'S', start: 3, end: 7 });
    const c = core([pagesRoot()]);

    const node = (await c.getPageOutline({ rootId: 'pages', path: 'm.md' })).sections[0]!;

    expect(node).not.toHaveProperty('content_hash');
    expect(node).not.toHaveProperty('contentHash');
    expect(node).not.toHaveProperty('headingPath');
    expect(node).not.toHaveProperty('heading_path');
  });

  /**
   * 0.2.59 — this operation REFUSES BY ENVELOPE, and that is a deliberate break
   * with its ancestor, which answered an empty list for a path that did not exist.
   *
   * It is single-target — one page key, no union and no batch — so there is no
   * per-item slot for an error to live in, unlike `get_sections`, which reports
   * `SECTION_NOT_FOUND` inside the item and keeps the rest of the batch. And an
   * envelope that "succeeded" with no page behind it could carry no `hash`, which
   * is the value the whole sectional-edit path closes on.
   */
  it('refuses a path that does not exist rather than answering an empty tree', async () => {
    const c = core([pagesRoot()]);

    await expect(c.getPageOutline({ rootId: 'pages', path: 'nope.md' })).rejects.toMatchObject({
      code: 'PAGE_NOT_FOUND',
    });
  });

  /**
   * 2.1.8 — `get_page_outline` gates on `require`, like every page op: a
   * non-builtin page root answers (it is indexed by its kind), and a system
   * root id is the same refusal as an unknown one.
   */
  it('answers on a non-builtin page root, and refuses a system root id like an unknown one', async () => {
    await writePage('notes', 'n.md', ['# Top', '', '<!-- anchor: abcdef12 -->', '## S', '', 'body', ''].join('\n'));
    await indexPageLikeTheIndexer('notes', 'notes', 'n.md');
    const c = core([pagesRoot(), notesRoot()]);

    const outline = await c.getPageOutline({ rootId: 'notes', path: 'n.md' });
    expect(JSON.stringify(outline)).toContain('abcdef12');

    await expect(c.getPageOutline({ rootId: 'plans', path: 'n.md' })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      message: expect.stringContaining("unknown rootId 'plans' (page roots in this project: pages, notes)"),
    });
  });

  /**
   * Every sibling operation refuses a half-named page; the ancestor of this one
   * used to answer. `page_path = NULL` matches no row, so the caller got "that page
   * has no sections" for a call that never named a page.
   */
  it('refuses a missing path instead of answering empty', async () => {
    const c = core([pagesRoot()]);
    await expect(
      c.getPageOutline({ rootId: 'pages' } as Parameters<typeof c.getPageOutline>[0]),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', hint: expect.stringContaining('list_pages') });
  });

  /**
   * 0.2.59 — the anchor variant is gone, and with it `is_known`.
   *
   * Asserted as an ABSENCE because the probe was a documented way to validate an
   * anchor before citing it in a `<section_ref/>`, and a caller still reaching for
   * it must fail loudly rather than get a plausible-looking outline back. The
   * replacement is `check_consistency` in bulk, or a per-item `SECTION_NOT_FOUND`
   * from `get_sections` as an existence test.
   */
  it('has no anchor variant and no is_known anywhere on the core', async () => {
    const c = core([pagesRoot()]);
    expect(c).not.toHaveProperty('listSections');

    await writePage('pages', 'm.md', ['# Top', '', 'body', ''].join('\n'));
    indexSection({ rootId: 'pages', anchor: 'abcdef12', page: 'm.md', heading: 'Top', level: 1, start: 1, end: 4 });
    const outline = await c.getPageOutline({ rootId: 'pages', path: 'm.md' });
    expect(outline).not.toHaveProperty('is_known');
    // And no pagination envelope either — the budget is the only valve.
    for (const key of ['total', 'hasMore', 'limit', 'offset']) {
      expect(outline).not.toHaveProperty(key);
    }
  });

  /**
   * An unknown type matches no XML tag, so the sweep returns `[]` — and `[]`
   * from this operation is the answer that authorizes a rename or a delete.
   * A mis-spelled type is exactly the case the caller most needs told about.
   */
  it('find_references on an unknown entity type refuses instead of reporting no consumers', async () => {
    const c = core([pagesRoot()]);
    await expect(c.findReferences({ target: 'entity', type: 'widgets', slug: 'w' })).rejects.toMatchObject({
      code: 'INVALID_TYPE',
      hint: expect.stringContaining('widget'),
    });
  });

  /**
   * The discriminator is not the argument. Each variant needs its own key, and
   * a missing one used to fail differently per variant: `page` refused, `entity`
   * answered "no consumers", and `section` answered with EVERY anchorless page
   * link in the project — the worst of the three, because it is a large,
   * confident, wrong `total` rather than a suspicious empty one.
   */
  it('find_references({ target: "section" }) without an anchor refuses instead of matching every anchorless link', async () => {
    // Two plain `@page` links, no anchors anywhere: the old `link.anchor ===
    // undefined` comparison reported both as citations of the missing section.
    await writePage('pages', 'a.md', '# A\n\nSee @b.md and @c.md.\n');
    const c = core([pagesRoot()]);

    await expect(
      c.findReferences({ target: 'section' } as Parameters<typeof c.findReferences>[0]),
    ).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      hint: expect.stringContaining('anchor'),
    });
  });

  it('find_references({ target: "entity" }) without a slug refuses instead of reporting no consumers', async () => {
    const c = core([pagesRoot()]);
    await expect(
      c.findReferences({ target: 'entity', type: 'widget' } as Parameters<typeof c.findReferences>[0]),
    ).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      hint: expect.stringContaining('slug'),
    });
  });

  /**
   * One slug is a lookup and wants the whole record; many slugs are a list and
   * want a row each. A flat `single_element` default made a view-less batch as
   * wide as N detail records — enough to hit the budget and come back truncated
   * where the same call used to return everything.
   */
  /**
   * 0.2.22 — the answer no longer depends on how many slugs were asked for.
   *
   * It used to: one slug meant `single_element`, several meant the narrower
   * `element_list_item`, so `['a']` and `['a','b']` returned DIFFERENT shapes
   * for `a`. Width is the caller's now, and `selectedFields` says what it got.
   */
  it('get_entities answers one shape regardless of batch size, and echoes it', () => {
    db.prepare(`INSERT INTO widget (slug, format, source) VALUES ('a', 'mermaid', 'graph TD;')`).run();
    db.prepare(`INSERT INTO widget (slug, format, source) VALUES ('b', 'mermaid', 'graph TD;')`).run();
    const c = core([pagesRoot()]);

    const one = c.getEntities({ type: 'widget', slugs: ['a'] });
    const many = c.getEntities({ type: 'widget', slugs: ['a', 'b'] });
    expect(one.selectedFields).toEqual(many.selectedFields);
    expect(one.selectedFields).toEqual(expect.arrayContaining(['slug', 'title', 'tags']));

    // `select: []` is the identity skeleton — a legal, cheap request.
    const skeleton = c.getEntities({ type: 'widget', slugs: ['a'], select: [] });
    expect(skeleton.selectedFields).toEqual(['slug', 'title', 'tags', 'href']);
    /**
     * The row is WIDER than its own echo by exactly `type`. Pinned here because
     * it is a live asymmetry rather than an accident nobody noticed: the
     * criterion `ac-select-jest-legalne-i-znaczy-sam-szki` fixes the echo at
     * these four, while `project()` puts the envelope's `type` on every record.
     * A patch asks the spec which of the two should move.
     */
    expect(skeleton.results[0]!.entity).toHaveProperty('type');
    expect(skeleton.selectedFields).not.toContain('type');
    /**
     * `href` is in the skeleton because a chip is a LABEL AND A LINK, and the
     * host is now the only thing that can supply the second: it is derived from
     * the type's `pathPrefix`, not declared in any schema, so a projection over
     * the schema alone would have quietly turned every rendered mention into
     * bold text. Present at the narrowest width, which is where it matters.
     */
    const row = skeleton.results[0]!.entity as Record<string, unknown>;
    expect(row.href).toBe('/widgets/a');
    expect(row.source).toBeUndefined();
  });

  /**
   * The barrier that keeps a page operation from naming a brief, a patch or the
   * entity catalogue is `PagesService`'s root containment — and it always held.
   * What it lacked was a CODE: the refusal arrived as a generic error, so a
   * transport reported "the server broke" where the honest answer was "that is
   * not an address, here is what is".
   */
  it('a path escaping the root is refused as an ARGUMENT, with the shape of a real one', async () => {
    const c = core([pagesRoot()]);
    await expect(
      c.getPage({ rootId: 'pages', path: '../.claude4spec/briefs/some-brief.md' }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', hint: expect.stringContaining('list_pages') });
  });

  it('get_entities refuses an oversized slug list rather than half-answering it', () => {
    const c = core([pagesRoot()]);
    expect(() =>
      c.getEntities({ type: 'widget', slugs: Array.from({ length: 200 }, (_, i) => `s${i}`) }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_ARGUMENT' }));
  });

  /**
   * 0.2.6 — the two halves of "fetch by key" now share ONE budget branch.
   *
   * `get_entities` used to DROP the tail it could not afford. The caller named
   * those slugs, so a missing one reads as "that entity does not exist" — the
   * confusion the whole error catalogue exists to prevent, and one that
   * authorizes a rename or a delete on a false premise.
   */
  describe('get_entities answers every key it was given', () => {
    beforeEach(() => {
      // Each row is deliberately huge: three of them cannot share one budget.
      const insert = db.prepare(`INSERT INTO widget (slug, format, source) VALUES (?, 'mermaid', ?)`);
      for (const slug of ['w1', 'w2', 'w3']) insert.run(slug, 'g'.repeat(60_000));
    });

    it('degrades past the budget instead of dropping, and never degrades the first item', () => {
      const c = core([pagesRoot()]);
      const result = c.getEntities({ type: 'widget', slugs: ['w1', 'w2', 'w3'], view: 'detail' });

      // Nothing the caller named goes missing.
      expect(result.results.map((r) => r.slug)).toEqual(['w1', 'w2', 'w3']);
      expect(result.truncated).toBe(true);
      // The instruction lives on the envelope — the item only says THAT it was cut.
      expect(result.message).toBeTruthy();
      expect(result).not.toHaveProperty('truncationHint');

      // A one-slug call is already the smallest possible retry, so the first
      // item is emitted whole: degrading it would leave the caller with no
      // answer AND no smaller subset to ask for.
      expect(result.results[0]!.entity).not.toBeNull();
      expect(result.results[0]).not.toHaveProperty('truncated');

      const cut = result.results.filter((r) => r.truncated === true);
      expect(cut.length).toBeGreaterThan(0);
      for (const item of cut) expect(item.entity).toBeNull();
    });

    /**
     * `entity: null` alone already means "no such entity". A budget cut must
     * therefore carry its own marker, or the two answers — "does not exist" and
     * "did not fit" — become the same answer, and only one of them is worth a
     * retry.
     */
    it('a missing slug is null WITHOUT truncated, so absence stays distinct from a cut', () => {
      const c = core([pagesRoot()]);
      const result = c.getEntities({ type: 'widget', slugs: ['w1', 'nope'], view: 'single_element' });

      const missing = result.results.find((r) => r.slug === 'nope')!;
      expect(missing.entity).toBeNull();
      expect(missing).not.toHaveProperty('truncated');
    });

    it('de-duplicates slugs, first occurrence keeping its position', () => {
      const c = core([pagesRoot()]);
      const result = c.getEntities({ type: 'widget', slugs: ['w2', 'w1', 'w2'], view: 'inline_mention' });
      expect(result.results.map((r) => r.slug)).toEqual(['w2', 'w1']);
    });

    /**
     * The default view widens with the size of the request, so it has to be
     * measured against the request that is actually served. Measuring the raw
     * list made `["order","order"]` — which answers with exactly one entity —
     * come back in the narrow list projection, while the identical de-duplicated
     * call came back whole.
     */
    /**
     * De-duplication used to decide the default WIDTH, so `['w1','w1']` — which
     * answers with exactly the entity `['w1']` answers with — could come back in
     * a different shape. Nothing depends on the count any more; what remains to
     * assert is that the duplicate collapses.
     */
    it('collapses a repeated slug, answering it once', () => {
      const c = core([pagesRoot()]);
      expect(c.getEntities({ type: 'widget', slugs: ['w1', 'w1'] }).results.map((r) => r.slug)).toEqual([
        'w1',
      ]);
    });

    /**
     * The host-side composition must not hand a renderer a degraded row: the
     * renderer reads `entity: null` as "no such entity" and prints it as missing.
     * A single-slug retry cannot degrade (the first item is never demoted), which
     * is what makes this terminate.
     */
    it('getEntitiesAll re-asks for truncated rows, so no caller sees a budget cut as absence', () => {
      const c = core([pagesRoot()]);
      const { results } = getEntitiesAll(c, { type: 'widget', slugs: ['w1', 'w2', 'w3'] });
      expect(results.map((r) => r.slug)).toEqual(['w1', 'w2', 'w3']);
      expect(results.filter((r) => r.truncated === true)).toEqual([]);
      for (const row of results) expect(row.entity).not.toBeNull();
    });
  });

  /**
   * The sweep must not stop at a page boundary.
   *
   * No project in this repo's own spec has more than a dozen references to one
   * entity, so a live walk cannot exercise this — which is exactly how a silent
   * cap at the core's default page size (100) would ship unnoticed and tell a
   * caller that 150 real call sites do not exist. A fake core with a known
   * population is the only honest way to assert it.
   */
  it('findReferencesAll pages past the default limit instead of taking the first page', async () => {
    const all = Array.from({ length: 2500 }, (_, i) => ({
      rootId: 'pages',
      pagePath: `p${i}.md`,
      tagType: 'single_element',
      line: i,
    }));
    let calls = 0;
    const fake = {
      findReferences: (input: { limit?: number; offset?: number }) => {
        calls++;
        const offset = input.offset ?? 0;
        const items = all.slice(offset, offset + (input.limit ?? 100));
        return Promise.resolve({ references: items, total: all.length, hasMore: offset + items.length < all.length });
      },
    } as unknown as DiscoveryCore;

    const hits = await findReferencesAll(fake, { target: 'entity', type: 'widget', slug: 'w' });

    expect(hits).toHaveLength(2500);
    expect(hits.map((h) => h.pagePath)).toEqual(all.map((h) => h.pagePath));
    expect(calls).toBeGreaterThan(1);
  });

  /**
   * 0.2.6 — a typo in `rootId` and a page that is not there are different
   * situations with different remedies, so they stop sharing a code.
   * `PAGE_NOT_FOUND` is the answer that authorizes a caller to stop looking;
   * saying it about an unknown root sent callers hunting for a file inside a
   * directory that never existed.
   */
  it('an unknown rootId is an ARGUMENT error naming the roots, not a missing page', async () => {
    const c = core([pagesRoot()]);
    await expect(c.listPages({ rootId: 'nope' })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      hint: expect.stringContaining('pages'),
    });
    // The root exists and the PATH does not — that one stays PAGE_NOT_FOUND.
    await expect(c.getPage({ rootId: 'pages', path: 'absent.md' })).rejects.toMatchObject({
      code: 'PAGE_NOT_FOUND',
    });
  });

  /**
   * 2.1.8 — the system roots are not addressable by the page core. Naming one
   * is not a special refusal: it is the SAME code and message shape as a typo.
   */
  it('[ac:ac-list-pages-z-rootid-plans-konczy-sie] list_pages({ rootId: "plans" }) is refused exactly like an unknown rootId', async () => {
    const c = core([pagesRoot(), notesRoot()]);
    const refusal = async (rootId: string) => {
      try {
        await c.listPages({ rootId });
      } catch (e) {
        return e as { code: string; message: string; hint?: string };
      }
      throw new Error(`list_pages({ rootId: '${rootId}' }) did not refuse`);
    };
    const plans = await refusal('plans');
    const nope = await refusal('nope');

    expect(plans.code).toBe('INVALID_ARGUMENT');
    expect(plans.code).toBe(nope.code);
    expect(plans.message).toBe("unknown rootId 'plans' (page roots in this project: pages, notes)");
    expect(nope.message).toBe("unknown rootId 'nope' (page roots in this project: pages, notes)");
    expect(plans.message.replace("'plans'", "'<id>'")).toBe(nope.message.replace("'nope'", "'<id>'"));
    expect(plans.hint).toBe(nope.hint);
  });

  /**
   * 2.1.8 — a `.html` file is a raw preview entry of the pages kind's file map,
   * never a page: it is not listed and not readable through `get_page`.
   */
  it('[ac:ac-plik-html-lezacy-w-korzeniu-stron-jes] a .html file in a page root is visible in that root\'s tree, but absent from list_pages (and get_page on it is PAGE_NOT_FOUND)', async () => {
    await writePage('pages', 'a.md', '# A\n');
    await writePage('pages', 'mock.html', '<html><body>preview</body></html>\n');
    const c = core([pagesRoot(), notesRoot()]);

    // Visible in the tree of THIS root (the sidebar's `GET /api/pages/:rootId`
    // walk) as the raw `html` entry of the pages kind's file map.
    const tree = await new PagesService(cwd, 'pages', 'pages').listTree();
    expect(tree).toContainEqual({ type: 'file', name: 'mock.html', path: 'mock.html', fileType: 'html' });
    expect(tree).toContainEqual(expect.objectContaining({ path: 'a.md', fileType: 'markdown' }));

    const listed = await c.listPages({ rootId: 'pages' });
    const paths = JSON.stringify(listed);
    expect(paths).toContain('a.md');
    expect(paths).not.toContain('mock.html');

    await expect(c.getPage({ rootId: 'pages', path: 'mock.html' })).rejects.toMatchObject({
      code: 'PAGE_NOT_FOUND',
      message: "no page 'mock.html' in root 'pages' (page roots: pages, notes)",
    });
  });

  /**
   * Regressions from a code review of this branch. Each one is a place where
   * routing a previously UNBOUNDED read through a bounded core op changed an
   * answer, which is the failure mode of the whole rewiring.
   */
  describe('bounds do not change answers', () => {
    beforeEach(() => {
      const insert = db.prepare(`INSERT INTO widget (slug, format, source) VALUES (?, 'mermaid', 'graph TD')`);
      for (let i = 0; i < 120; i++) insert.run(`w${String(i).padStart(3, '0')}`);
    });

    it('an EMPTY tag list matches nothing, while an absent one means no filter', () => {
      const c = core([pagesRoot()]);
      const filtered = c.listEntities({ type: 'widget', tags: [], filter: 'or' });
      const unfiltered = c.listEntities({ type: 'widget' });
      if (filtered.mode !== 'items' || unfiltered.mode !== 'items') throw new Error('expected item mode');
      // `<tagged_list tags=""/>` must render nothing, not the entire type.
      expect(filtered.total).toBe(0);
      expect(unfiltered.total).toBe(120);
    });

    it('getEntitiesAll serves more slugs than one call may ask for', () => {
      const c = core([pagesRoot()]);
      const slugs = Array.from({ length: 120 }, (_, i) => `w${String(i).padStart(3, '0')}`);
      // The agent-facing op still refuses: that cap is its contract.
      expect(() => c.getEntities({ type: 'widget', slugs })).toThrowError(
        expect.objectContaining({ code: 'INVALID_ARGUMENT' }),
      );
      // Host-side composition (a page renderer, the CLI) batches instead.
      const { results } = getEntitiesAll(c, { type: 'widget', slugs });
      expect(results).toHaveLength(120);
      expect(results.map((r) => r.slug)).toEqual(slugs);
    });

    it('listEntitiesAll exhausts past the page size instead of truncating', () => {
      const c = core([pagesRoot()]);
      const page = c.listEntities({ type: 'widget' });
      if (page.mode !== 'items') throw new Error('expected item mode');
      expect(page.items.length).toBeLessThan(120);
      expect(page.hasMore).toBe(true);
      expect(listEntitiesAll(c, { type: 'widget' })).toHaveLength(120);
    });
  });

  /**
   * Rule 11 is the ONE rule tied to a specific root, and this is what that buys.
   *
   * `M{NN}` numbering is a convention of the built-in `pages` root; the root that
   * holds entity-type pages never adopted it and tags by `entity-{type}` instead.
   * Sweeping every root would mint modules out of any root that happens to hold a
   * `modules/mNN-*.md` and then report each one as uncovered — a warning about a
   * numbering scheme that root does not use.
   */
  it('rule 11 counts modules from the built-in pages root alone', async () => {
    await fs.mkdir(path.join(cwd, '.claude4spec'), { recursive: true });
    await fs.writeFile(
      path.join(cwd, '.claude4spec', 'config.json'),
      JSON.stringify({ consistency: { requireModuleAc: 'warn' } }),
      'utf-8',
    );
    await writePage('pages', 'modules/m16-onboarding.md', '# M16\n');
    await writePage('notes', 'modules/m99-not-a-module.md', '# Not one\n');

    const c = core([pagesRoot(), notesRoot()], [widgetModule(), acBackendModule]);
    const report = await c.checkConsistency({});
    const flagged = (report.modulesWithoutAc as Array<{ module: string }>).map((r) => r.module);

    expect(flagged).toContain('m16');
    expect(flagged).not.toContain('m99');
  });

  /**
   * 2.1.9 (M19 `q91m4kgl`) — the report's page key. Every row that points at a
   * page names it by `(rootId, pagePath)`, whatever rule produced it: the
   * reference rules, the structure rules 7/13/15/16 (15 and 16 used to say
   * `path`), and rule 11, whose row names the module's page.
   */
  it('[ac:ac-kazdy-wiersz-check-consistency-wskazu] every check_consistency row that points at a page carries rootId', async () => {
    await fs.mkdir(path.join(cwd, '.claude4spec'), { recursive: true });
    await fs.writeFile(
      path.join(cwd, '.claude4spec', 'config.json'),
      JSON.stringify({ consistency: { requireModuleAc: 'warn' } }),
      'utf-8',
    );
    await writePage(
      'pages',
      'refs.md',
      [
        '# Refs',
        '',
        '<inline_mention type="widget" slug="nope"/>',
        '',
        '<tagged_list type="widget" tags="no-such-tag"/>',
        '',
        '<section_ref anchor="zzzzzz99"/>',
        '',
        '## Loose heading',
        '',
        '<!-- anchor: dupdup11 -->',
        '## First',
        '',
        '```md',
        '<!-- anchor: tracetra -->',
        '## Example',
        '```',
        '',
      ].join('\n'),
    );
    await writePage('pages', 'dup.md', ['<!-- anchor: dupdup11 -->', '# Second', ''].join('\n'));
    await writePage('pages', 'open.md', ['# Open', '', '```', '## Swallowed', ''].join('\n'));
    await writePage('pages', 'modules/m16-onboarding.md', '<!-- anchor: m16xxxx1 -->\n# M16\n');

    const report = await core([pagesRoot()], [widgetModule(), acBackendModule]).checkConsistency({});

    const pageRows: Record<string, Array<Record<string, unknown>>> = {
      brokenReferences: report.brokenReferences as Array<Record<string, unknown>>,
      invalidTagReferences: report.invalidTagReferences as Array<Record<string, unknown>>,
      brokenExtensionReferences: report.brokenExtensionReferences as Array<Record<string, unknown>>,
      unanchoredHeadings: report.unanchoredHeadings as Array<Record<string, unknown>>,
      anchorLinesInCode: report.anchorLinesInCode as Array<Record<string, unknown>>,
      unclosedCodeBlocks: report.unclosedCodeBlocks as Array<Record<string, unknown>>,
      modulesWithoutAc: report.modulesWithoutAc as Array<Record<string, unknown>>,
      duplicateAnchorOccurrences: (report.duplicateAnchors as Array<{ occurrences: Array<Record<string, unknown>> }>).flatMap(
        (d) => d.occurrences,
      ),
    };
    for (const [bucket, rows] of Object.entries(pageRows)) {
      // Each bucket was actually exercised — an empty bucket would pass vacuously.
      expect(rows.length, bucket).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row, bucket).toMatchObject({ rootId: 'pages', pagePath: expect.any(String) });
        expect(row, bucket).not.toHaveProperty('path');
      }
    }
    expect(pageRows.brokenReferences!.map((r) => r.pagePath)).toEqual(['refs.md']);
    expect(pageRows.anchorLinesInCode!.map((r) => r.pagePath)).toEqual(['refs.md']);
    expect(pageRows.unclosedCodeBlocks!.map((r) => r.pagePath)).toEqual(['open.md']);
    // 2.1.23 — rule 8 row `{ rootId, pagePath, anchor, line }` under `brokenExtensionReferences`.
    expect(pageRows.brokenExtensionReferences).toContainEqual(
      expect.objectContaining({ rootId: 'pages', pagePath: 'refs.md', anchor: 'zzzzzz99', line: expect.any(Number) }),
    );
    expect(report).not.toHaveProperty('brokenSectionRefs');
    expect(pageRows.modulesWithoutAc).toEqual([
      expect.objectContaining({ module: 'm16', rootId: 'pages', pagePath: 'modules/m16-onboarding.md' }),
    ]);
    expect(pageRows.duplicateAnchorOccurrences!.map((o) => o.pagePath).sort()).toEqual(['dup.md', 'refs.md']);
  });

  it('search_pages: on an indexed root a match outside every section (frontmatter, preamble, unanchored heading) is a page-level hit', async () => {
    await writePage(
      'pages',
      'outside.md',
      ['---', 'title: needle in fm', '---', 'needle preamble', '', '<!-- anchor: inside01 -->', '## In', 'needle inside', '', '## Loose', 'needle loose', ''].join('\n'),
    );
    await indexPageLikeTheIndexer('pages', 'pages', 'outside.md');
    const result = await core([pagesRoot()]).searchPages({ query: 'needle', mode: 'map' });
    if (result.mode !== 'map') throw new Error('expected map mode');
    const byKind = result.items.map((h) => [h.kind, h.anchor ?? null, h.matchCount]);
    expect(byKind).toEqual(expect.arrayContaining([['section', 'inside01', 1], ['page', null, 3]]));
  });

  describe('2.0.0 — rule 2 and the shared brokenReferences list', () => {
    it('rule 2 reports an entity_tag row whose entity no longer exists', async () => {
      db.prepare(`INSERT INTO widget (slug, format, source) VALUES ('flow', 'mermaid', 'graph TD')`).run();
      db.prepare(`INSERT OR IGNORE INTO tag (slug, name) VALUES ('t1', 't1')`).run();
      db.prepare(`INSERT INTO entity_tag (entity_type, entity_slug, tag_slug) VALUES ('widget', 'flow', 't1')`).run();
      db.prepare(`INSERT INTO entity_tag (entity_type, entity_slug, tag_slug) VALUES ('widget', 'gone', 't1')`).run();
      const report = await core([pagesRoot()]).checkConsistency({ rule: 2 });
      expect(report.orphanedEntityTags).toEqual([{ entityType: 'widget', entitySlug: 'gone', tagSlug: 't1' }]);
    });

    it('rules 1, 5 and 6 share one list told apart by reason; `rule` keeps only its own rows', async () => {
      await writePage(
        'pages',
        'refs.md',
        [
          '<inline_mention type="widget" slug="ghost"/>',
          '<inline_mention type="nosuchtype" slug="x"/>',
          '',
        ].join('\n'),
      );
      const c = core([pagesRoot()]);
      const all = await c.checkConsistency({});
      expect((all.brokenReferences as Array<{ reason: string }>).map((r) => r.reason).sort()).toEqual(['missing', 'unknown']);
      expect(all.brokenReferenceCounts).toEqual({ missing: 1, unknown: 1 });
      const unknownOnly = await c.checkConsistency({ rule: 6 });
      expect((unknownOnly.brokenReferences as Array<{ reason: string }>).map((r) => r.reason)).toEqual(['unknown']);
      const missingOnly = await c.checkConsistency({ rule: 'broken-reference' });
      expect((missingOnly.brokenReferences as Array<{ slug: string }>).map((r) => r.slug)).toEqual(['ghost']);
    });
  });

  /**
   * 2.1.65 (M19 `q91m4kgl`, `2apqeg9q`) — `check_consistency` and
   * `find_references` read every page whole: there is no byte threshold past
   * which content stops being read. The page is prose only (no JSX, no
   * backticks) and over 1 MiB in UTF-8 bytes; the tags sit in its LAST section.
   */
  describe('2.1.65 — whole-page reads, no byte threshold', () => {
    const MIB = 1024 * 1024;

    /** A prose page over 1 MiB in UTF-8 bytes, `last` closing its last section; returns the body and the 1-based line of `last`. */
    function hugePage(last: string): { body: string; lastLine: number } {
      const lines: string[] = ['# Duża strona', ''];
      const prose = 'Zażółć gęślą jaźń — zwykła proza bez kodu i bez znaczników, wiersz numer';
      let section = 0;
      while (Buffer.byteLength(lines.join('\n'), 'utf8') <= MIB + 4096) {
        lines.push(`## Sekcja ${++section}`, '');
        for (let i = 0; i < 200; i++) lines.push(`${prose} ${section}.${i}.`);
        lines.push('');
      }
      lines.push('## Ostatnia sekcja', '', 'Ostatni akapit przed znacznikami.', '');
      lines.push(last);
      const lastLine = lines.length;
      lines.push('');
      return { body: lines.join('\n'), lastLine };
    }

    // ASSUMPTION:dev-0004 — the criterion names rule 1 for a broken `<section_ref/>`, which
    // the catalogue files under rule 8; both are asserted from the same last line.
    it('[ac:m19-consistency-no-size-limit] rule 1 (and rule 8) report the broken refs in the last section of a page over 1 MiB', async () => {
      const { body, lastLine } = hugePage(
        'Zobacz <inline_mention type="widget" slug="ghost"/> oraz <section_ref anchor="zzzzzz99"/>.',
      );
      expect(Buffer.byteLength(body, 'utf8')).toBeGreaterThan(MIB);
      expect(body).not.toContain('`');
      await writePage('pages', 'huge.md', body);
      const c = core([pagesRoot()]);

      // Rule 1 — the missing entity in the last section.
      const rule1 = await c.checkConsistency({ rule: 1 });
      expect(rule1.brokenReferences).toEqual([
        expect.objectContaining({ rootId: 'pages', pagePath: 'huge.md', type: 'widget', slug: 'ghost', line: lastLine, reason: 'missing' }),
      ]);
      // Rule 8 — the broken `<section_ref/>` on the same line.
      const rule8 = await c.checkConsistency({ rule: 8 });
      expect(rule8.brokenExtensionReferences).toEqual([
        expect.objectContaining({ rootId: 'pages', pagePath: 'huge.md', anchor: 'zzzzzz99', line: lastLine }),
      ]);
    });

    it('[ac:m19-references-no-size-limit] find_references returns the section_ref in the last section of a page over 1 MiB', async () => {
      const { body, lastLine } = hugePage('Odsyłacz <section_ref anchor="cel12345"/> na samym końcu.');
      expect(Buffer.byteLength(body, 'utf8')).toBeGreaterThan(MIB);
      await writePage('pages', 'huge.md', body);

      const found = await core([pagesRoot()]).findReferences({ target: 'section', anchor: 'cel12345' });
      expect(found.total).toBe(1);
      expect(found.references).toEqual([
        expect.objectContaining({ rootId: 'pages', pagePath: 'huge.md', tagType: 'section_ref', line: lastLine }),
      ]);
    });
  });

  /**
   * Rule 14 — a tag entities carry that no embed selects on.
   *
   * The rule exists because a tag is only worth assigning where something reads
   * it; it is OFF by default because a tag is ALSO a plain filter axis
   * (`list_entities({tags})`) and an author's own search handle, so on a corpus
   * that never adopted the convention every one of those would read as a defect.
   */
  describe('rule 14 — tags without a consumer', () => {
    async function setConsistency(value: Record<string, string>): Promise<void> {
      await fs.mkdir(path.join(cwd, '.claude4spec'), { recursive: true });
      await fs.writeFile(
        path.join(cwd, '.claude4spec', 'config.json'),
        JSON.stringify({ consistency: value }),
        'utf-8',
      );
    }

    function tagWidget(tag: string, slug = 'flow'): void {
      db.prepare(`INSERT OR IGNORE INTO tag (slug, name) VALUES (?, ?)`).run(tag, tag);
      db.prepare(
        `INSERT INTO entity_tag (entity_type, entity_slug, tag_slug) VALUES ('widget', ?, ?)`,
      ).run(slug, tag);
    }

    beforeEach(() => {
      db.prepare(`INSERT INTO widget (slug, format, source) VALUES ('flow', 'mermaid', 'graph TD')`).run();
    });

    it('says nothing until the project turns it on', async () => {
      const before = await core([pagesRoot()]).checkConsistency({});
      tagWidget('srv-legacy');
      const after = await core([pagesRoot()]).checkConsistency({});

      expect(after.tagsWithoutConsumer).toEqual([]);
      // Not merely an empty bucket — an unconfigured project's counters do not
      // move either, so the rule cannot be felt without being asked for.
      expect(after.summary).toEqual(before.summary);
    });

    it('reports the tag, how many entities carry it, and at the configured severity', async () => {
      tagWidget('srv-legacy');
      tagWidget('srv-legacy', 'flow2');
      db.prepare(`INSERT INTO widget (slug, format, source) VALUES ('flow2', 'mermaid', 'graph TD')`).run();
      await setConsistency({ requireTagConsumer: 'warn' });

      const report = await core([pagesRoot()]).checkConsistency({});

      expect(report.tagsWithoutConsumer).toEqual([
        { tag: 'srv-legacy', entityCount: 2, severity: 'warn' },
      ]);
      expect(report.summary.warnings).toBeGreaterThanOrEqual(1);
    });

    it('a tag some tagged_list embed names is consumed, wherever that embed sits', async () => {
      tagWidget('used');
      await writePage('pages', 'catalog.md', '# Catalog\n\n<tagged_list type="widget" tags="used"/>\n');
      await setConsistency({ requireTagConsumer: 'error' });

      const report = await core([pagesRoot()]).checkConsistency({});

      expect(report.tagsWithoutConsumer).toEqual([]);
    });

    /**
     * The exemption that keeps the rule from contradicting the report two
     * buckets down: `entity-{slug}` and `mNN` on an AC have a consumer, it is
     * just rules 10/11 rather than an embed. Unconditional — those tags mean
     * what they mean whether or not those rules are switched on to say so.
     */
    it('exempts the AC tags whose consumer is a rule rather than an embed', async () => {
      applyProjection(db, [widgetModule(), acBackendModule]);
      db.prepare(
        `INSERT INTO ac (slug, title, status) VALUES ('ac-x', 'X happens', 'active')`,
      ).run();
      // `topic` rides along as the control: it proves the AC's tags reach the
      // rule at all, so the two exemptions below are an exemption rather than a
      // type the sweep never looked at.
      for (const tag of ['entity-flow', 'm16', 'topic']) {
        db.prepare(`INSERT OR IGNORE INTO tag (slug, name) VALUES (?, ?)`).run(tag, tag);
        db.prepare(
          `INSERT INTO entity_tag (entity_type, entity_slug, tag_slug) VALUES ('ac', 'ac-x', ?)`,
        ).run(tag);
      }
      await setConsistency({ requireTagConsumer: 'warn' });

      const report = await core([pagesRoot()], [widgetModule(), acBackendModule]).checkConsistency({});

      expect(report.tagsWithoutConsumer).toEqual([
        { tag: 'topic', entityCount: 1, severity: 'warn' },
      ]);
    });
  });

  it('check_consistency severity filters by ROW, not by bucket', async () => {
    // The AC-coverage buckets carry a per-row severity from config, so filtering
    // them wholesale made `severity: "error"` return an empty list while
    // `summary.errors` still counted those rows.
    const c = core([pagesRoot()]);
    const report = await c.checkConsistency({ severity: 'error' });
    const rows = report.entitiesWithoutAcCoverage as Array<{ severity: string }>;
    expect(rows.every((r) => r.severity === 'error')).toBe(true);
  });

  it('overview lists each page root as { id, name, dir, builtin, pageCount } — no regime flags', async () => {
    await writePage('pages', 'a.md', '# A\n');
    await writePage('notes', 'n.md', 'plain\n');
    const c = core([pagesRoot(), notesRoot()]);

    const result = await c.overview();

    // 2.1.8: every page root is indexed and in the reference graph, so there
    // is no per-root regime to declare up front.
    expect(result.roots).toEqual([
      { id: 'pages', name: 'Pages', dir: 'pages', builtin: true, pageCount: 1 },
      { id: 'notes', name: 'Notes', dir: 'notes', builtin: false, pageCount: 1 },
    ]);
    expect(result.claude4spec).toBe('test');
  });

  /**
   * `overview` is the ORIENTATION call, and the line between it and
   * `describe_types` is what keeps it cheap: five scalars per type, never a
   * schema and never a view list. An agent that has to page through generated
   * JSON Schema to learn how many endpoints exist has been handed the wrong
   * operation, so the absence assertions below matter as much as the presence
   * ones.
   */
  it('[ac:ac-operacja-overview-zwraca-per-aktywny] reports five scalars per active type, and neither schema nor views', async () => {
    const withTools: BackendModule = {
      ...widgetModule(),
      systemPrompt: {
        roleNoun: 'Widgets',
        mcpToolsLine: 'widget-tools: spin, unspin',
      },
    };
    const c = core([pagesRoot()], [withTools]);

    const result = await c.overview();

    expect(result.types.widget).toEqual({
      count: 0,
      payloadVersion: 1,
      // Falls back to `roleNoun` when the type declares no narrative block.
      description: 'Widgets',
      roleNoun: 'Widgets',
      mcpToolsLine: 'widget-tools: spin, unspin',
    });
    expect(result.types.widget).not.toHaveProperty('schema');
    expect(result.types.widget).not.toHaveProperty('views');
  });

  it('[ac:ac-operacja-overview-zwraca-per-aktywny] omits mcpToolsLine for a type that contributes no server of its own', async () => {
    // The default fixture declares `roleNoun` and nothing else. An absent key,
    // not an empty string — the row says "no custom tools", it does not
    // advertise a server that is not there.
    const result = await core([pagesRoot()]).overview();

    expect(result.types.widget).not.toHaveProperty('mcpToolsLine');
    expect(result.types.widget).toMatchObject({ roleNoun: 'Widgets', payloadVersion: 1 });
  });

  it('[ac:ac-operacja-overview-zwraca-per-aktywny] lists only ACTIVE types — a deactivated one is absent, not zero-counted', async () => {
    const gadget: BackendModule = { ...widgetModule(), type: 'gadget' };
    // Available but not active: the host knows it, `overview` does not list it.
    const pluginHost = host([widgetModule()], [widgetModule(), gadget]);
    const c = createDiscoveryCore({
      reader: new RawEntityReader(db, pluginHost),
      db,
      host: pluginHost,
      serialization: new SerializationEngine(pluginHost),
      roots: [pagesRoot()],
      projectDir: cwd,
      packageVersion: 'test',
    });

    const result = await c.overview();

    expect(Object.keys(result.types)).toEqual(['widget']);
  });

  /**
   * 0.2.40 — the search_pages rework. Every case here is a contract the
   * previous shape either got wrong or left unstated.
   */
  describe('search_pages — the reworked contract (0.2.40)', () => {
    async function threeSectionPage(): Promise<DiscoveryCore> {
      // Two matches inside ONE section, one inside another.
      await writePage(
        'pages',
        'a.md',
        [
          '# Top', // 1
          '## Alpha', // 2
          'needle here', // 3
          'and needle again', // 4
          '## Beta', // 5
          'a needle in beta', // 6
          '', // 7
        ].join('\n'),
      );
      indexSection({ rootId: 'pages', anchor: 'aaaaaa11', page: 'a.md', heading: 'Alpha', start: 2, end: 4 });
      indexSection({ rootId: 'pages', anchor: 'bbbbbb22', page: 'a.md', heading: 'Beta', start: 5, end: 7 });
      return core([pagesRoot()]);
    }

    /**
     * The refusal exists to stop a false negative, so refusing a pattern that
     * matches perfectly well is the same failure inverted — and `[^\n]` is the
     * canonical WITHIN-line idiom, the very thing this operation does.
     */
    it('a within-line negated class is answered, not refused — the guard aims at line-CROSSING patterns', async () => {
      const c = await threeSectionPage();
      const result = await c.searchPages({ regex: '^[^\\n]*needle', mode: 'count' });
      if (result.mode !== 'count') throw new Error('unreachable');
      expect(result.matches).toBe(3);

      // The genuinely line-crossing sibling is still refused.
      await expect(c.searchPages({ regex: 'needle[\\s\\S]*beta' })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
      });
    });

    /**
     * A match can fall outside every section on an INDEXED root — above the
     * first heading, or under one the indexer gave no anchor. The row says so
     * with `kind`, which is why a consumer must branch on `kind` and not on
     * "this root has an index, so `anchor` is guaranteed".
     */
    it('a match outside every section of an indexed root comes back as a `page` hit with no anchor', async () => {
      const c = await threeSectionPage();
      const result = await c.searchPages({ query: 'Top' });
      if (result.mode === 'count') throw new Error('unreachable');
      const row = result.items[0]!;
      expect(row.kind).toBe('page');
      expect(row.anchor).toBeUndefined();
      expect(row.path).toBe('a.md');
    });

    it('defaults to `map`, not `hits` — the cheap rung is what you get for not choosing', async () => {
      const c = await threeSectionPage();
      const result = await c.searchPages({ query: 'needle' });
      expect(result.mode).toBe('map');
      if (result.mode !== 'map') throw new Error('unreachable');
      // Identity only: no prose is carried by the default answer.
      for (const row of result.items) {
        expect(row.hunks).toBeUndefined();
        expect(row.omittedChars).toBeUndefined();
      }
    });

    it('a hit is a SECTION and a match is a LINE: two matches in one section collapse, carrying matchCount', async () => {
      const c = await threeSectionPage();
      const result = await c.searchPages({ query: 'needle' });
      if (result.mode === 'count') throw new Error('unreachable');

      expect(result.items).toHaveLength(2);
      const alpha = result.items.find((h) => h.anchor === 'aaaaaa11')!;
      expect(alpha.matchCount).toBe(2);
      expect(alpha.heading).toBe('Alpha');
      expect(alpha.headingPath).toEqual(['Alpha']);
      expect(result.items.find((h) => h.anchor === 'bbbbbb22')!.matchCount).toBe(1);

      // The invariant behind the collapse: no two hits ever share an anchor.
      const anchors = result.items.map((h) => h.anchor);
      expect(new Set(anchors).size).toBe(anchors.length);
    });

    it('count reports both sums — hits (comparable with the rungs above) and matching lines', async () => {
      const c = await threeSectionPage();
      const result = await c.searchPages({ query: 'needle', mode: 'count' });
      if (result.mode !== 'count') throw new Error('expected count mode');
      expect(result.total).toBe(2); // two sections
      expect(result.matches).toBe(3); // three lines
    });

    it('`pages` is no longer a mode — the ladder has exactly three rungs', async () => {
      const c = await threeSectionPage();
      const result = await c.searchPages({ query: 'needle', mode: 'pages' as never });
      // Not a crash and not a fourth shape: an unknown value simply is not one
      // of the three, and the operation answers on the rung it does have.
      expect(['count', 'map', 'hits']).toContain(result.mode);
    });

    it('a full limit/offset traversal returns every hit exactly once, in the declared order', async () => {
      await writePage('pages', 'b.md', ['## One', 'needle', '## Two', 'needle', '## Three', 'needle', ''].join('\n'));
      indexSection({ rootId: 'pages', anchor: 'cccccc31', page: 'b.md', heading: 'One', start: 1, end: 2 });
      indexSection({ rootId: 'pages', anchor: 'cccccc32', page: 'b.md', heading: 'Two', start: 3, end: 4 });
      indexSection({ rootId: 'pages', anchor: 'cccccc33', page: 'b.md', heading: 'Three', start: 5, end: 6 });
      const c = core([pagesRoot()]);

      const seen: string[] = [];
      for (let offset = 0; offset < 3; offset++) {
        const page = await c.searchPages({ query: 'needle', limit: 1, offset });
        if (page.mode === 'count') throw new Error('unreachable');
        for (const row of page.items) seen.push(row.anchor!);
      }
      // Each exactly once, and in (rootId, path, line_start) order.
      expect(seen).toEqual(['cccccc31', 'cccccc32', 'cccccc33']);
    });

    it('rejects a regex that could only match across a line boundary, rather than answering zero hits', async () => {
      const c = await threeSectionPage();
      for (const regex of ['foo\\nbar', 'foo[\\s\\S]*bar', '(?s)foo.*bar', '(?i)needle']) {
        await expect(c.searchPages({ query: undefined, regex })).rejects.toMatchObject({
          code: 'INVALID_ARGUMENT',
        });
      }
      // A pattern that CAN match a line is untouched — including `(?:` groups,
      // which are not inline flag groups however much they look like one.
      const ok = await c.searchPages({ regex: '(?:nee)dle' });
      if (ok.mode === 'count') throw new Error('unreachable');
      expect(ok.items.length).toBeGreaterThan(0);
    });

    it('the path valves reject a page before it is opened', async () => {
      await writePage('pages', 'keep/a.md', ['## A', 'needle', ''].join('\n'));
      await writePage('pages', 'drop/b.md', ['## B', 'needle', ''].join('\n'));
      indexSection({ rootId: 'pages', anchor: 'dddddd41', page: 'keep/a.md', heading: 'A', start: 1, end: 2 });
      indexSection({ rootId: 'pages', anchor: 'dddddd42', page: 'drop/b.md', heading: 'B', start: 1, end: 2 });
      const c = core([pagesRoot()]);

      const included = await c.searchPages({ query: 'needle', pathInclude: '^keep/' });
      if (included.mode === 'count') throw new Error('unreachable');
      expect(included.items.map((h) => h.path)).toEqual(['keep/a.md']);

      const excluded = await c.searchPages({ query: 'needle', pathExclude: '^drop/' });
      if (excluded.mode === 'count') throw new Error('unreachable');
      expect(excluded.items.map((h) => h.path)).toEqual(['keep/a.md']);
    });

    it('the anchors valve narrows the scan to the named sections', async () => {
      const c = await threeSectionPage();
      const result = await c.searchPages({ query: 'needle', anchors: ['bbbbbb22'] });
      if (result.mode === 'count') throw new Error('unreachable');
      expect(result.items).toHaveLength(1);
      expect(result.items[0]!.anchor).toBe('bbbbbb22');
    });

    it('overlapping context windows merge into one block — no line is emitted twice', async () => {
      const c = await threeSectionPage();
      const result = await c.searchPages({ query: 'needle', mode: 'hits', context: 2 });
      if (result.mode !== 'hits') throw new Error('expected hits mode');

      const alpha = result.items.find((h) => h.anchor === 'aaaaaa11')!;
      // Two matches on adjacent lines with two lines of context each: ONE hunk,
      // not two overlapping ones.
      expect(alpha.hunks).toHaveLength(1);
      const occurrences = alpha.hunks![0]!.split('needle here').length - 1;
      expect(occurrences).toBe(1);
      expect(alpha.omittedChars).toBe(0);
    });

    it('hits carry hunks; map does not — that is the whole difference between the rungs', async () => {
      const c = await threeSectionPage();
      const hits = await c.searchPages({ query: 'needle', mode: 'hits' });
      if (hits.mode !== 'hits') throw new Error('expected hits mode');
      const alpha = hits.items.find((h) => h.anchor === 'aaaaaa11')!;
      expect(alpha.hunks!.join('\n')).toContain('needle');
      // Same identity as the map row would carry, plus the prose.
      expect(alpha).toMatchObject({ kind: 'section', path: 'a.md', matchCount: 2 });
    });

    // ── 2.1.118 — the atomized mode criteria, one `it` each ──────────────────

    it('[ac:ac-trzy-tryby-search-pages-odpowiadaja-n] without a `mode` parameter search_pages answers in `map` mode', async () => {
      const c = await threeSectionPage();
      const implicit = await c.searchPages({ query: 'needle' });
      const explicit = await c.searchPages({ query: 'needle', mode: 'map' });
      expect(implicit.mode).toBe('map');
      // The very answer an explicit `map` gives — not a fourth default shape.
      expect(implicit).toEqual(explicit);
    });

    it('[ac:ac-trzy-tryby-search-pages-odpowiadaja-n-2] `count` returns the number of sections with a hit and the total number of matches', async () => {
      const c = await threeSectionPage();
      const result = await c.searchPages({ query: 'needle', mode: 'count' });
      // Exactly the two numbers: no rows, no paging.
      expect(result).toEqual({ mode: 'count', total: 2, matches: 3 });
      // Alpha holds two matching lines, Beta one: 2 sections, 3 matches.
    });

    it('[ac:ac-trzy-tryby-search-pages-odpowiadaja-n-3] `map` returns rows { rootId, path, anchor, heading, headingPath, matchCount } without a single character of content', async () => {
      const c = await threeSectionPage();
      const result = await c.searchPages({ query: 'needle', mode: 'map' });
      if (result.mode !== 'map') throw new Error('expected map mode');
      expect(result.items).toEqual([
        { kind: 'section', rootId: 'pages', path: 'a.md', anchor: 'aaaaaa11', heading: 'Alpha', headingPath: ['Alpha'], matchCount: 2 },
        { kind: 'section', rootId: 'pages', path: 'a.md', anchor: 'bbbbbb22', heading: 'Beta', headingPath: ['Beta'], matchCount: 1 },
      ]);
      // ASSUMPTION:dev-0019 — `kind` rides on every row as the section/page
      // discriminator; it carries no content. Nothing else does either.
      for (const row of result.items) {
        expect(Object.keys(row).sort()).toEqual(['anchor', 'heading', 'headingPath', 'kind', 'matchCount', 'path', 'rootId']);
        expect(row).not.toHaveProperty('hunks');
        expect(row).not.toHaveProperty('omittedChars');
        // Not one character of the matched prose anywhere in the row.
        const serialized = JSON.stringify(row);
        for (const prose of ['needle here', 'and needle again', 'a needle in beta', 'needle']) {
          expect(serialized).not.toContain(prose);
        }
      }
    });

    it('[ac:ac-trzy-tryby-search-pages-odpowiadaja-n-4] `hits` adds `hunks[]` and `omittedChars` to the row', async () => {
      const c = await threeSectionPage();
      const map = await c.searchPages({ query: 'needle', mode: 'map' });
      const hits = await c.searchPages({ query: 'needle', mode: 'hits' });
      if (map.mode !== 'map' || hits.mode !== 'hits') throw new Error('expected map and hits');
      expect(hits.items).toHaveLength(map.items.length);
      hits.items.forEach((hit, i) => {
        const { hunks, omittedChars, ...identity } = hit;
        // The map row, unchanged …
        expect(identity).toEqual(map.items[i]);
        // … plus the two fields.
        expect(Array.isArray(hunks)).toBe(true);
        expect(hunks!.length).toBeGreaterThan(0);
        expect(hunks!.join('\n')).toContain('needle');
        expect(typeof omittedChars).toBe('number');
      });
      expect(Object.keys(hits.items[0]!).sort()).toEqual([
        'anchor', 'heading', 'headingPath', 'hunks', 'kind', 'matchCount', 'omittedChars', 'path', 'rootId',
      ]);
    });

    // ── 2.2.30 — the budget charges pattern execution only ──────────────────────

    it('[ac:ac-przebieg-ktorego-wykonanie-wzorca-mie] page reads slower than the budget do not end a run whose matching fits', async () => {
      for (const name of ['a.md', 'b.md', 'c.md']) await writePage('pages', name, 'a needle line\n');
      /*
       * Every page read waits 40 ms against a 50 ms budget, so the run spends
       * well over the budget on I/O. A wall-clock deadline refused it at the
       * third page; the pattern-execution budget must not.
       */
      const original = PageSource.prototype.read;
      const spy = vi.spyOn(PageSource.prototype, 'read').mockImplementation(async function (
        this: PageSource,
        rootId: string,
        rel: string,
      ) {
        await new Promise((resolve) => setTimeout(resolve, 40));
        return original.call(this, rootId, rel);
      });
      try {
        const c = core([pagesRoot()], undefined, undefined, 50);
        const started = Date.now();
        for (const mode of ['map', 'hits'] as const) {
          const result = await c.searchPages({ query: 'needle', mode });
          if (result.mode !== mode) throw new Error(`expected ${mode}`);
          expect(result.items.map((i) => i.path)).toEqual(['a.md', 'b.md', 'c.md']);
        }
        expect(Date.now() - started).toBeGreaterThan(50);
      } finally {
        spy.mockRestore();
      }
    });

    it('[ac:ac-kazdy-parametr-ktory-odmowa-search-bu] SEARCH_BUDGET_EXCEEDED of search_pages names rootId, pathInclude/pathExclude and anchors, and nothing else as a valve', async () => {
      await writePage('pages', 'a.md', 'a needle line\n');
      const c = core([pagesRoot()], undefined, undefined, 0);
      let refused: { code?: string; message?: string; hint?: string } = {};
      try {
        await c.searchPages({ query: 'needle' });
      } catch (err) {
        refused = err as typeof refused;
      }
      expect(refused.code).toBe('SEARCH_BUDGET_EXCEEDED');
      expect(refused.message).toContain('executing the pattern');
      for (const valve of ['rootId', 'pathInclude', 'pathExclude', 'anchors']) {
        expect(refused.message).toContain(valve);
      }
      for (const notAValve of ['--root-id', '--path-include', 'limit', 'offset', 'mode']) {
        expect(refused.message).not.toContain(notAValve);
        expect(refused.hint).not.toContain(notAValve);
      }
      // The retry example narrows with those valves only.
      expect(refused.hint).toContain('rootId:');
      expect(refused.hint).toContain('pathInclude:');
    });
  });

  it('search_pages: a match on a non-builtin root outside every section is a page-level hit', async () => {
    await writePage('pages', 'a.md', ['<!-- anchor: abcdef12 -->', '# T', 'needle', ''].join('\n'));
    await writePage('notes', 'n.md', 'needle\n');
    indexSection({ rootId: 'pages', anchor: 'abcdef12', page: 'a.md', heading: 'T', start: 1, end: 4 });
    const c = core([pagesRoot(), notesRoot()]);

    const result = await c.searchPages({ query: 'needle', mode: 'hits' });
    if (result.mode !== 'hits') throw new Error('expected hit mode');

    expect(result.items.find((h) => h.rootId === 'pages')).toMatchObject({ kind: 'section', anchor: 'abcdef12' });
    /*
     * 2.1.8 — `notes` is indexed like every page root; `n.md` has no section,
     * so its match sits outside every section and collapses per PAGE, with no
     * anchor.
     */
    const flat = result.items.find((h) => h.rootId === 'notes')!;
    expect(flat).toMatchObject({ kind: 'page', path: 'n.md', matchCount: 1 });
    expect(flat.anchor).toBeUndefined();
  });
});

/**
 * 0.2.13 — `--pages <dir>` / `?pages=<dir>`, against the REAL core (2.1.8: it
 * re-points only the builtin root's `dir`).
 *
 * The unit test for `applyPagesOverride` asserts the root it returns, and the
 * route test stubs `findReferences` entirely. Between them they left the only
 * question that matters unasked: does a sweep over the narrowed list actually
 * read anything? It did not — the override set `referenceValidated: false`,
 * which is the exact property `findReferences` filters roots on, so every
 * `--pages` sweep answered `{ references: [], total: 0 }` and both tests stayed
 * green. This is the test that fails on that.
 */
describe('applyPagesOverride, through the core that consumes it', () => {
  let cwd: string;
  let db: Database.Database;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-pages-override-'));
    db = createTestDb();
    applyProjection(db, [widgetModule()]);
    db.prepare(`INSERT INTO widget (slug, format, source) VALUES ('flow', 'mermaid', 'graph TD')`).run();
  });
  afterEach(async () => {
    db.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  const build = (roots: Root[]): DiscoveryCore => {
    const pluginHost = host([widgetModule()]);
    return createDiscoveryCore({
      reader: new RawEntityReader(db, pluginHost),
      db,
      host: pluginHost,
      serialization: new SerializationEngine(pluginHost),
      roots,
      projectDir: cwd,
      packageVersion: 'test',
    });
  };

  const write = async (dir: string, rel: string, body: string): Promise<void> => {
    const abs = path.join(cwd, dir, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, body, 'utf-8');
  };

  const CITES = '# Notes\n\n<inline_mention type="widget" slug="flow"/>\n';

  const overridden = (roots: Root[], dir: string): DiscoveryCore => {
    const { roots: rs, unindexedRootIds } = applyPagesOverride(roots, dir, cwd);
    const pluginHost = host([widgetModule()]);
    return createDiscoveryCore({
      reader: new RawEntityReader(db, pluginHost),
      db,
      host: pluginHost,
      serialization: new SerializationEngine(pluginHost),
      roots: rs,
      unindexedRootIds,
      projectDir: cwd,
      packageVersion: 'test',
    });
  };

  it('an UNDECLARED directory is swept under the builtin root\'s id — the flag is not a silent no-op', async () => {
    await write('scratch', 'draft.md', CITES);
    const found = await overridden([pagesRoot()], 'scratch').findReferences({ target: 'entity', type: 'widget', slug: 'flow' });
    expect(found.total).toBe(1);
    expect(found.references[0]).toMatchObject({ rootId: 'pages', pagePath: 'draft.md' });
  });

  it('2.1.8: the other page roots are still swept alongside the re-pointed builtin one', async () => {
    await write('pages', 'configured.md', CITES);
    await write('scratch', 'draft.md', CITES);
    await write('docs', 'guide.md', CITES);
    const docs: Root = { id: 'docs', name: 'Docs', dir: 'docs', kind: 'pages', builtin: false };

    const found = await overridden([pagesRoot(), docs], 'scratch').findReferences({ target: 'entity', type: 'widget', slug: 'flow' });
    // `pages/configured.md` is out (its root now points at `scratch/`); `docs` stays.
    expect(found.references.map((h) => [h.rootId, h.pagePath])).toEqual([
      ['docs', 'guide.md'],
      ['pages', 'draft.md'],
    ]);
  });

  it('a hit from the re-pointed root carries NO anchor, even when a real page shares its name', async () => {
    /**
     * `anchorFor` matches `section_index` on `(rootId, pagePath, line)` alone,
     * and the re-pointed root keeps its id — so a hit in `drafts/notes.md` would
     * borrow the anchor of `pages/notes.md`. The row is inserted by hand: what
     * is under test is the JOIN, not the indexer.
     */
    await write('pages', 'notes.md', CITES);
    await write('drafts', 'notes.md', CITES);
    db.prepare(
      `INSERT INTO section_index
         (rootId, anchor, page_path, parent_anchor, heading_level, heading_text,
          content_hash, body, line_start, line_end, paragraph_count)
       VALUES ('pages', 'aaaa1111', 'notes.md', NULL, 1, 'Notes', 'h', '', 1, 9, 1)`,
    ).run();

    // The configured root DOES get the anchor — the control.
    const wideHit = (await build([pagesRoot()]).findReferences({ target: 'entity', type: 'widget', slug: 'flow' })).references[0]!;
    expect(wideHit.anchor).toBe('aaaa1111');
    // An override naming the configured dir changes nothing.
    const same = (await overridden([pagesRoot()], './pages').findReferences({ target: 'entity', type: 'widget', slug: 'flow' })).references[0]!;
    expect(same.anchor).toBe('aaaa1111');

    const hit = (await overridden([pagesRoot()], 'drafts').findReferences({ target: 'entity', type: 'widget', slug: 'flow' })).references[0]!;
    expect(hit.pagePath).toBe('notes.md');
    expect(hit.anchor).toBeUndefined();
  });
});

/**
 * 0.2.77 — the FAIL-CLOSED read gate, and the one operation deliberately outside it.
 *
 * The rule: a read that hands out coordinates or identities the caller then
 * WRITES against is refused while its projection is marked, rather than answered
 * from pre-recompute state. A quiet answer off old data is content corruption,
 * not a stale view.
 */
describe('the fail-closed read gate', () => {
  let cwd: string;
  let db: Database.Database;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-stale-gate-'));
    db = createTestDb();
    applyProjection(db, [widgetModule()]);
    await fs.mkdir(path.join(cwd, 'pages'), { recursive: true });
  });

  afterEach(async () => {
    db.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  function gatedCore(status: ProjectionStatusRegistry): DiscoveryCore {
    const pluginHost = host([widgetModule()]);
    return createDiscoveryCore({
      reader: new RawEntityReader(db, pluginHost),
      db,
      host: pluginHost,
      serialization: new SerializationEngine(pluginHost),
      roots: [
        {
          id: 'pages',
          name: 'Pages',
          dir: 'pages',
          kind: 'pages',
          builtin: true,
        } as Root,
      ],
      projectDir: cwd,
      packageVersion: 'test',
      projectionStatus: status,
    });
  }

  it('[ac:ac-odczyt-typu-encji-oznaczonego-jako-ni] refuses a marked entity type with INDEX_STALE, never an empty list', () => {
    db.prepare(`INSERT INTO widget (slug, format, source) VALUES ('flow', 'mermaid', 'graph TD')`).run();
    const status = new ProjectionStatusRegistry();
    const c = gatedCore(status);
    // Fresh: the row is there, so an empty answer later cannot be mistaken for
    // "there is nothing".
    expect(c.listEntities({ type: 'widget', mode: 'items' })).toMatchObject({ mode: 'items' });

    status.markStale(PROJECTION_IDS.entities, 'widget');

    /**
     * The two wrong answers this refuses are named in the criterion itself: an
     * EMPTY LIST (which reads as "no such entities" and is acted on as a fact)
     * and the LIST FROM BEFORE the recompute (which reads as current). Both are
     * indistinguishable from a correct answer at the call site.
     */
    expect(() => c.listEntities({ type: 'widget', mode: 'items' })).toThrowError(
      expect.objectContaining({ code: 'INDEX_STALE' }),
    );
    expect(() => c.getEntities({ type: 'widget', slugs: ['flow'] })).toThrowError(
      expect.objectContaining({ code: 'INDEX_STALE' }),
    );
  });

  it('leaves an UNMARKED entity type answering normally', () => {
    db.prepare(`INSERT INTO widget (slug, format, source) VALUES ('flow', 'mermaid', 'graph TD')`).run();
    const status = new ProjectionStatusRegistry();
    const c = gatedCore(status);
    status.markStale(PROJECTION_IDS.entities, 'some-other-type');
    // The entity projection keys on the TYPE, so one bad table does not take the
    // whole store down with it.
    expect(c.listEntities({ type: 'widget', mode: 'items' })).toMatchObject({ mode: 'items' });
  });

  it('[ac:ac-odczyt-backrefow-przy-oznaczonej-nies] refuses backrefs on ANY link-map marking, whichever target is asked about', async () => {
    const status = new ProjectionStatusRegistry();
    const c = gatedCore(status);
    status.markStale(PROJECTION_IDS.pageLinks, 'pages:some-other-source.md');

    /**
     * The refusal sits on the QUERY, not on the caller, and it is global from a
     * local marking — the one projection where that is true. `reverseIndex`
     * aggregates over every source page, so an unrecomputed source makes the
     * source list wrong for every target.
     */
    await expect(c.findReferences({ target: 'page', rootId: 'pages', path: 'anything.md' })).rejects.toMatchObject({
      code: 'INDEX_STALE',
    });
  });

  it('refuses get_sections under a GLOBAL marking, even when the anchors resolve to no page', async () => {
    const status = new ProjectionStatusRegistry();
    const c = gatedCore(status);
    // A failed full rebuild leaves the marking global and `section_index` empty
    // — so the per-page gate has no page to ask about, and its loop body never
    // runs. The gate has to answer the whole-projection question first, or it
    // passes exactly when it must not.
    status.markStale(PROJECTION_IDS.sections);

    await expect(c.getSections({ anchors: ['deadbeef'] })).rejects.toMatchObject({
      code: 'INDEX_STALE',
    });
  });

  it('[ac:ac-get-page-zwraca-tresc-i-wazny-expecte] keeps get_page answering while the outline and sections refuse', async () => {
    await fs.writeFile(path.join(cwd, 'pages', 'a.md'), '# A\n\nbody\n', 'utf-8');
    const status = new ProjectionStatusRegistry();
    const c = gatedCore(status);
    status.markStale(PROJECTION_IDS.sections, 'pages:a.md');

    await expect(c.getPageOutline({ rootId: 'pages', path: 'a.md' })).rejects.toMatchObject({
      code: 'INDEX_STALE',
    });

    /**
     * `get_page` is EXCLUDED BY CONSTRUCTION, not by oversight: it reads the
     * file through `PageSource`, not a projection, so there is nothing about it
     * that could be stale. That makes it the rescue path — content plus a hash
     * that is valid RIGHT NOW, which is everything `update_page` needs. Gate it
     * too and a marked section index would leave no way to write the page at all.
     */
    const page = await c.getPage({ rootId: 'pages', path: 'a.md' });
    expect(page.results).toEqual([{ heading_text: 'A', heading_level: 1, body: '\nbody\n' }]);
    expect(page.hash).toBe(createHash('sha256').update('# A\n\nbody\n', 'utf-8').digest('hex'));
  });
});

/**
 * 2.1.9 — the `skills` root (M52 `i5frb6it`) in agent discovery: its kind
 * carries `references`, so the reference sweeps read its package files; it
 * selects no `m06-*`, so a hit there has no anchor; and `search_pages` (with the
 * rest of page discovery) iterates only the roots of kind `pages`.
 */
describe('the skills root in discovery (M52)', () => {
  let cwd: string;
  let db: Database.Database;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-skills-discovery-'));
    db = createTestDb();
    applyProjection(db, [widgetModule()]);
    db.prepare(`INSERT INTO widget (slug, format, source) VALUES ('flow', 'mermaid', 'graph TD')`).run();
  });
  afterEach(async () => {
    db.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  /** The core the project context builds: page roots + the registry's reference-only roots. */
  const build = (): DiscoveryCore => {
    const pluginHost = host([widgetModule()]);
    const roots = [pagesRoot()];
    return createDiscoveryCore({
      reader: new RawEntityReader(db, pluginHost),
      db,
      host: pluginHost,
      serialization: new SerializationEngine(pluginHost),
      roots,
      referenceRoots: new RootRegistry(roots).referenceOnly(),
      projectDir: cwd,
      packageVersion: 'test',
    });
  };

  const write = async (rel: string, body: string): Promise<void> => {
    const abs = path.join(cwd, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, body, 'utf-8');
  };

  const indexRow = (rootId: string, anchor: string, page: string, start: number, end: number): void => {
    db.prepare(
      `INSERT INTO section_index
         (rootId, anchor, page_path, parent_anchor, heading_level, heading_text,
          content_hash, body, line_start, line_end, paragraph_count)
       VALUES (?, ?, ?, NULL, 1, 'H', 'hash', '', ?, ?, 1)`,
    ).run(rootId, anchor, page, start, end);
  };

  it('[ac:ac-trafienie-find-references-w-korzeniu] a find_references hit in a root whose kind did not select anchor injection (`skills`) carries no `anchor` field; a hit in a `pages` root keeps its anchor', async () => {
    await write('pages/spec.md', '<!-- anchor: aaaaaa11 -->\n# Spec\n\n<inline_mention type="widget" slug="flow"/>\n');
    indexRow('pages', 'aaaaaa11', 'spec.md', 1, 4);
    await write('.claude4spec/skills/reviewer/SKILL.md', '---\ntitle: R\n---\n# Reviewer\n\nUse <inline_mention type="widget" slug="flow"/>.\n');
    // Even a stray index row for the skills file does not give its hit an anchor: the gate is the KIND.
    indexRow('skills', 'bbbbbb22', 'reviewer/SKILL.md', 1, 3);

    const found = await build().findReferences({ target: 'entity', type: 'widget', slug: 'flow' });
    expect(found.total).toBe(2);
    const inSkills = found.references.find((r) => r.rootId === 'skills')!;
    expect(inSkills).toMatchObject({ rootId: 'skills', pagePath: 'reviewer/SKILL.md', tagType: 'inline_mention', line: 3 });
    expect(inSkills).not.toHaveProperty('anchor');
    expect(found.references.find((r) => r.rootId === 'pages')).toMatchObject({ pagePath: 'spec.md', anchor: 'aaaaaa11' });
  });

  it('[ac:m52-skill-files-not-in-search-pages] a skill package file never appears in search_pages results, and the `skills` root is not a search target', async () => {
    await write('pages/spec.md', '# Spec\n\nneedle in the spec\n');
    await write('.claude4spec/skills/reviewer/SKILL.md', '---\ntitle: R\n---\n# Reviewer\n\nneedle in a skill\n');
    await write('.claude4spec/skills/reviewer/workflows/brief.md', '# Brief\n\nneedle in a subfile\n');
    const c = build();
    const res = await c.searchPages({ query: 'needle', mode: 'hits' });
    if (res.mode !== 'hits') throw new Error('expected hit mode');
    expect(res.items.map((h) => `${h.rootId}:${h.path}`)).toEqual(['pages:spec.md']);
    await expect(c.searchPages({ query: 'needle', rootId: 'skills' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    // The other page operations do not address it either.
    await expect(c.listPages({ rootId: 'skills' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });
});
