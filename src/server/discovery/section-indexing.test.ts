/**
 * The discovery core read against the REAL indexer.
 *
 * `discovery.test.ts` mirrors the indexer's coordinate arithmetic in the test
 * itself, which is fine for stating intent but shares a weakness with the bug it
 * covers: if the mirror drifts from the indexer, the test agrees with the drift.
 * Here `SectionIndexerService` writes `section_index` and the core reads it, so
 * nothing in between is re-implemented.
 *
 * This exists because the frontmatter shift survived a green unit suite, a live
 * MCP probe against a real project, and a browser pass. The probe looked
 * convincing — a plausible 2169-character body — but that project's index turned
 * out to be entirely stale, so the read proved nothing either way. An indexer
 * that runs inside the test cannot be stale.
 */

import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '../../../tests/helpers/test-db.js';
import { SectionIndexerService } from '../services/section-indexer.js';
import { PagesService } from '../services/pages.js';
import { createDiscoveryCore } from './index.js';
import { RawEntityReader } from './raw-entity-reader.js';
import { SerializationEngine } from '../core/plugin-host/serialization-engine.js';
import type { Root } from '../../shared/types.js';
import type { DiscoveryCore, GetSectionsResult, SectionResultItem } from './types.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import type { WatchSubscriber } from '../fs/watcher.js';

const host = {
  listEntities: () => [],
  listAvailable: () => [],
  getEntity: () => null,
  getAvailable: () => null,
  isActive: () => false,
  entityExists: () => false,
  getEntityService: () => null,
} as unknown as ProjectPluginHost;

const pagesRoot: Root = { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true };

/**
 * Unwraps a single-anchor `get_sections` call, asserting the item IS a section.
 *
 * Keyed on what the error variant carries: since 0.2.16 a section item's own
 * `body` and `edges` are both optional, so neither one identifies it.
 */
function sectionItem(result: GetSectionsResult): SectionResultItem {
  const item = result.results[0];
  if (!item || 'error' in item) {
    throw new Error(`expected a section item, got ${JSON.stringify(item)}`);
  }
  return item;
}

describe('discovery core over the real section indexer', () => {
  let cwd: string;
  let db: Database.Database;
  let pages: PagesService;
  let indexer: SectionIndexerService | undefined;
  let core: DiscoveryCore;

  beforeEach(async () => {
    indexer = undefined;
    // Reset with the indexer it belongs to. Left standing, the subscriber from
    // the first test keeps serving every later one, holding that indexer's
    // pending-injection map — so minted anchors stop reaching disk after test
    // one, and any case that re-reads a page it just indexed sees a file with
    // no anchor comments and mints fresh ones on the next pass.
    injection = undefined;
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-section-index-test-'));
    db = createTestDb();
    pages = new PagesService(cwd, 'pages', 'pages');
    await pages.ensureRoot();
    core = createDiscoveryCore({
      reader: new RawEntityReader(db, host),
      db,
      host,
      serialization: new SerializationEngine(host),
      roots: [pagesRoot],
      projectDir: cwd,
      packageVersion: 'test',
    });
  });

  afterEach(async () => {
    db.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  let injection: WatchSubscriber | undefined;

  async function index(relPath: string, content: string): Promise<void> {
    await pages.write(relPath, { body: content });
    // ONE long-lived indexer per test, as in production. A fresh instance per
    // call would discard the service's own state and quietly make the
    // cross-page anchor cases pass for the wrong reason.
    indexer ??= new SectionIndexerService(
      db,
      new Map([['pages', { pages }]]),
      { broadcast: () => {} } as never,
      host,
    );
    injection ??= indexer.anchorInjectionSubscriber(() => {});
    // 0.2.76: `write-back` runs FIRST and mints the anchors itself, then the
    // projection indexes an already-anchored file. Driving them in that order
    // here is what keeps this rig honest about production — the reverse order
    // would index coordinates the injection then shifts.
    await injection.onChange('context:test', 'pages:pages', relPath, 'external');
    await indexer.indexPage('pages', relPath);
  }

  function anchorOf(heading: string): string {
    const row = db.prepare('SELECT anchor FROM section_index WHERE heading_text = ?').get(heading) as
      | { anchor: string }
      | undefined;
    if (!row) throw new Error(`no indexed section titled ${heading}`);
    return row.anchor;
  }

  it('returns the section that was indexed, on a page with frontmatter', async () => {
    await index(
      'fm.md',
      [
        '---',
        'title: A page with frontmatter',
        'order: 2',
        'tags: [alpha, beta]',
        '---',
        '',
        '# Top',
        '',
        '## Alpha',
        '',
        'ALPHA BODY LINE',
        '',
        '## Beta',
        '',
        'BETA BODY LINE',
        '',
      ].join('\n'),
    );

    const beta = sectionItem(await core.getSections({ anchors: [anchorOf('Beta')] }));

    expect(beta.body).toContain('BETA BODY LINE');
    // The frontmatter shift dragged the PREVIOUS section in and cut this one's tail.
    expect(beta.body).not.toContain('ALPHA BODY LINE');
    expect(beta.body).not.toContain('title: A page with frontmatter');

    const alpha = sectionItem(await core.getSections({ anchors: [anchorOf('Alpha')] }));
    expect(alpha.body).toContain('ALPHA BODY LINE');
    expect(alpha.body).not.toContain('BETA BODY LINE');
  });

  it('reports a section size that matches the body it will return', async () => {
    await index('fm2.md', ['---', 'title: X', '---', '', '# Top', '', '## Only', '', 'measured content', ''].join('\n'));

    const outline = await core.getPageOutline({ rootId: 'pages', path: 'fm2.md' });
    // 'Only' nests under 'Top', so it is a CHILD in the tree, not a top-level row.
    const row = outline.sections.flatMap((n) => [n, ...(n.children ?? [])]).find((s) => s.heading === 'Only');
    const fetched = sectionItem(await core.getSections({ anchors: [row!.anchor] }));

    // `size` exists so a caller can decide whether to fetch. A size that
    // describes different bytes than the fetch returns is worse than none.
    expect(row!.size).toBe(Buffer.byteLength(fetched.body!, 'utf8'));
  });

  it('attaches the right anchor to a search hit on a page with frontmatter', async () => {
    await index(
      'fm3.md',
      ['---', 'title: Y', 'order: 9', '---', '', '# Top', '', '## Hay', '', 'a needle here', ''].join('\n'),
    );

    const result = await core.searchPages({ query: 'needle', mode: 'hits' });
    if (result.mode !== 'hits') throw new Error('expected hit mode');

    expect(result.items[0]).toMatchObject({ kind: 'section', anchor: anchorOf('Hay') });
  });

  /**
   * 0.2.59 — `headingPath` survives the loss of its column, rebuilt by climbing
   * `parent_anchor`. Three levels with a level JUMP over `###`, because depth is
   * not level: the chain has three elements, not four.
   */
  it('derives a multi-level headingPath, innermost last', async () => {
    await index('deep.md', ['# Top', '', '## Middle', '', '#### Leaf', '', 'a needle here', ''].join('\n'));

    const result = await core.searchPages({ query: 'needle', mode: 'map' });
    if (result.mode !== 'map') throw new Error('expected map mode');

    expect(result.items[0]?.headingPath).toEqual(['Top', 'Middle', 'Leaf']);
  });

  /**
   * An anchor is an identity regime. `section_index.anchor` is UNIQUE, so a
   * duplicate never raised — the upsert simply took whichever page was scanned
   * last, and the loser's section became unaddressable. Two properties have to
   * hold: the collision is REPORTED, and until it is fixed the read is
   * deterministic rather than a function of directory order.
   */
  describe('2.0.0 — rules 7, 13, 15, 16 read the shared section parser', () => {
    it('rule 7 reports a heading without an anchor; a ## X inside a code block is code', async () => {
      // Written without indexing, so no anchor is minted.
      await pages.write('raw.md', { body: ['## Loose', 'x', '```md', '## In code', '```', ''].join('\n') });
      const report = await core.checkConsistency({ rule: 7 });
      expect(report.unanchoredHeadings).toEqual([
        { rootId: 'pages', pagePath: 'raw.md', line: 1, heading: 'Loose' },
      ]);
    });

    it('rule 13 ignores the same anchor inside a code block', async () => {
      const a = '<!-- anchor: samesame -->';
      await index('code-dup.md', ['# Top', '', a, '## Real', 'x', '', '```md', a, '## Example', '```', ''].join('\n'));
      const report = await core.checkConsistency({ rule: 'duplicate-anchor' });
      expect(report.duplicateAnchors).toEqual([]);
    });

    it('rule 15 reports an anchor line in code right above a heading-shaped line — nothing without the heading', async () => {
      await index(
        'trace.md',
        ['# Top', '', '```md', '<!-- anchor: tracetra -->', '## Example', '<!-- anchor: lonelyli -->', 'text', '```', ''].join('\n'),
      );
      const report = await core.checkConsistency({ rule: 15 });
      expect(report.anchorLinesInCode).toEqual([
        expect.objectContaining({ pagePath: 'trace.md', anchor: 'tracetra' }),
      ]);
      // Informational: a warning, never an error.
      expect(report.summary.errors).toBe(0);
    });

    it('rule 16 reports a code block or a multi-line comment nothing closes, by its opening line', async () => {
      await index('open.md', ['# Top', '', 'x', '```', '## Swallowed', ''].join('\n'));
      await index('open-comment.md', ['# Top', '', '<!--', '## Hidden', ''].join('\n'));
      const report = await core.checkConsistency({ rule: 'unclosed-code-block' });
      const rows = report.unclosedCodeBlocks as Array<{ pagePath: string; line: number }>;
      expect(rows.map((r) => r.pagePath).sort()).toEqual(['open-comment.md', 'open.md']);
      // `line` is the OPENING line, in the page body's coordinates.
      for (const r of rows) {
        const body = (await pages.read(r.pagePath)).body.split('\n');
        expect(body[r.line - 1]).toBe(r.pagePath === 'open.md' ? '```' : '<!--');
      }
    });

    it('[entity:check-consistency] 2.1.65 — rule 16 also reports a fence that only the end of its list item or block quote ends', async () => {
      await index('in-list.md', ['# Top', '', '- item', '  ```', '  ## Swallowed', '', 'after the list', ''].join('\n'));
      await index('in-quote.md', ['# Top', '', '> ```', '> ## Swallowed', 'plain', ''].join('\n'));
      await index('closed-in-list.md', ['# Top', '', '- item', '  ```', '  x', '  ```', '', 'after', ''].join('\n'));
      const report = await core.checkConsistency({ rule: 16 });
      const rows = report.unclosedCodeBlocks as Array<{ rootId: string; pagePath: string; line: number }>;
      expect(rows.map((r) => r.pagePath).sort()).toEqual(['in-list.md', 'in-quote.md']);
      for (const r of rows) {
        expect(r.rootId).toBe('pages');
        // `line` is the fence's opening line, in the page body's coordinates.
        const body = (await pages.read(r.pagePath)).body.split('\n');
        expect(body[r.line - 1]!.trim().replace(/^>\s*/, '')).toBe('```');
      }
      // Informational, never an error.
      expect(report.summary.errors).toBe(0);
    });

    it('rule accepts 1–17; anything else is INVALID_ARGUMENT naming the catalogue', async () => {
      await expect(core.checkConsistency({ rule: 18 })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      for (let r = 1; r <= 17; r++) await expect(core.checkConsistency({ rule: r })).resolves.toBeTruthy();
    });
  });

  describe('duplicate anchors', () => {
    const dup = '<!-- anchor: dupdupdu -->';

    it('two headings sharing an anchor are reported by check_consistency, with every location', async () => {
      await index(
        'dup.md',
        ['# Top', '', dup, '## First', '', 'one', '', dup, '## Second', '', 'two', ''].join('\n'),
      );

      const report = await core.checkConsistency({ rule: 'duplicate-anchor' });
      const rows = report.duplicateAnchors as Array<{
        anchor: string;
        occurrences: Array<{ rootId: string; pagePath: string; line: number; heading: string }>;
      }>;

      expect(rows).toHaveLength(1);
      expect(rows[0]!.anchor).toBe('dupdupdu');
      // Both locations, or the author cannot tell which copy to re-anchor.
      expect(rows[0]!.occurrences.map((o) => o.heading)).toEqual(['First', 'Second']);
      expect(rows[0]!.occurrences.map((o) => o.pagePath)).toEqual(['dup.md', 'dup.md']);
      expect(rows[0]!.occurrences[0]!.line).toBeLessThan(rows[0]!.occurrences[1]!.line);
      // It is an error, and the summary says so before any filter.
      expect(report.summary).toMatchObject({ errors: expect.any(Number) });
      expect((report.summary as { errors: number }).errors).toBeGreaterThan(0);
    });

    /**
     * Found by running the rule against the real specification: the placeholder
     * `xxxxxxxx` appears in two pages that DOCUMENT the anchor format, and was
     * reported as a collision. The indexer only ever counts an anchor comment
     * that occupies a whole line and heads a heading; the rule has to draw the
     * same line, or it reports prose as a defect — and a rule that cries wolf
     * gets filtered out, which is worse than not having it.
     */
    it('an anchor MENTIONED in prose, heading nothing, is not an occurrence', async () => {
      const prose = `Line that merely explains the format: ${dup} is the shape.`;
      await index('doc-a.md', ['# Top', '', prose, '', 'body', ''].join('\n'));
      await index('doc-b.md', ['# Top', '', prose, '', 'body', ''].join('\n'));

      const report = await core.checkConsistency({ rule: 'duplicate-anchor' });
      expect(report.duplicateAnchors).toEqual([]);
    });

    /**
     * The mirror image, and what 0.2.75 changed about it. The indexer's anchor
     * matcher used to accept a comment sitting MID-SENTENCE above a heading, so
     * a line of prose about the format became that heading's identity and the
     * rule had to report it to keep the two honest.
     *
     * It no longer does: an anchor comment is a whole LINE. The rule follows
     * without being touched — it resolves occurrences through the indexer's own
     * `parseHeadings` — and the section keeps the anchor the writer gave it,
     * which is why the two headings below are anchorless rather than colliding.
     * The reason the matcher had to tighten is the upward walk: it now crosses a
     * BLOCK of anchor lines, and a loose match would let a sentence quoting the
     * syntax be swallowed into that block and out of the previous section's body.
     */
    it('an anchor mid-sentence above a heading is prose, not that heading\'s identity', async () => {
      const inline = `The format is ${dup} by the way.`;
      await index('inline-a.md', ['# Top', '', inline, '## One', '', 'ONE', ''].join('\n'));
      await index('inline-b.md', ['# Top', '', inline, '## Two', '', 'TWO', ''].join('\n'));

      const report = await core.checkConsistency({ rule: 'duplicate-anchor' });
      expect(report.duplicateAnchors).toEqual([]);
    });

    it('an anchor line that heads nothing is not an occurrence', async () => {
      // Trailing anchor with no heading after it — the indexer skips it too.
      await index('orphan-a.md', ['# Top', '', 'body', '', dup, ''].join('\n'));
      await index('orphan-b.md', ['# Top', '', 'body', '', dup, ''].join('\n'));

      const report = await core.checkConsistency({ rule: 'duplicate-anchor' });
      expect(report.duplicateAnchors).toEqual([]);
    });

    it('within one page the FIRST occurrence owns the anchor', async () => {
      await index(
        'dup2.md',
        ['# Top', '', dup, '## First', '', 'ONE BODY', '', dup, '## Second', '', 'TWO BODY', ''].join('\n'),
      );

      const item = sectionItem(await core.getSections({ anchors: ['dupdupdu'] }));
      expect(item.heading_text).toBe('First');
      expect(item.body).toContain('ONE BODY');
    });

    it('across pages the lowest-sorting path owns it, whichever page is indexed last', async () => {
      const page = (heading: string, body: string) =>
        ['# Top', '', dup, `## ${heading}`, '', body, ''].join('\n');

      // Index the LATER path first, so scan order and the rule disagree.
      await index('zzz.md', page('FromZ', 'Z BODY'));
      await index('aaa.md', page('FromA', 'A BODY'));
      const afterOneOrder = sectionItem(await core.getSections({ anchors: ['dupdupdu'] }));

      // Re-index the loser: it must not take the row back.
      await index('zzz.md', page('FromZ', 'Z BODY'));
      const afterReindex = sectionItem(await core.getSections({ anchors: ['dupdupdu'] }));

      expect(afterOneOrder.page_path).toBe('aaa.md');
      expect(afterReindex.page_path).toBe('aaa.md');
      expect(afterReindex.body).toContain('A BODY');
    });

    /**
     * The cross-page tie-break must not eat an ordinary edit. A MOVE and a
     * DUPLICATE look identical at the instant of the conflict — both are
     * "another page's row holds this anchor" — so a tie-break that simply
     * refuses the write deletes the section: the new page's write is blocked,
     * then the old page's re-index drops a row for an anchor it no longer has,
     * and nothing owns it. Cutting a section from one page into another is far
     * more common than a duplicate, so this is the case that must not break.
     */
    it('a section cut from one page and pasted into a later-sorting one stays addressable', async () => {
      const moved = '<!-- anchor: movedanc -->';
      await index('aaa.md', ['# Top', '', moved, '## Moved', '', 'MOVED BODY', ''].join('\n'));

      // Paste lands first, cut lands second — the order that breaks a naive guard.
      await index('zzz.md', ['# Top', '', moved, '## Moved', '', 'MOVED BODY', ''].join('\n'));
      await index('aaa.md', ['# Top', '', 'nothing left here', ''].join('\n'));

      const item = sectionItem(await core.getSections({ anchors: ['movedanc'] }));
      expect(item.page_path).toBe('zzz.md');
      expect(item.body).toContain('MOVED BODY');
    });

    it('re-anchoring the winning page hands the anchor to the surviving claimant', async () => {
      await index('aaa.md', ['# Top', '', dup, '## Winner', '', 'A BODY', ''].join('\n'));
      await index('zzz.md', ['# Top', '', dup, '## Loser', '', 'Z BODY', ''].join('\n'));
      expect(sectionItem(await core.getSections({ anchors: ['dupdupdu'] })).page_path).toBe('aaa.md');

      // Author fixes the duplicate by re-anchoring the winner.
      await index('aaa.md', ['# Top', '', '<!-- anchor: freshanc -->', '## Winner', '', 'A BODY', ''].join('\n'));

      const item = sectionItem(await core.getSections({ anchors: ['dupdupdu'] }));
      expect(item.page_path).toBe('zzz.md');
      expect(item.body).toContain('Z BODY');
    });

    it('a freshly injected anchor never lands on one already in use', async () => {
      // Occupy a value, then let the generator mint into a table that holds it.
      await index('taken.md', ['# Top', '', dup, '## Held', '', 'held', ''].join('\n'));
      await index('fresh.md', ['# Top', '', '## Minted', '', 'minted', ''].join('\n'));

      const anchors = (
        db.prepare('SELECT anchor, page_path FROM section_index').all() as Array<{
          anchor: string;
          page_path: string;
        }>
      ).filter((r) => r.page_path === 'fresh.md');

      expect(anchors.length).toBeGreaterThan(0);
      expect(anchors.map((a) => a.anchor)).not.toContain('dupdupdu');
      // And the held section is still addressable — nothing overwrote it.
      expect(sectionItem(await core.getSections({ anchors: ['dupdupdu'] })).heading_text).toBe('Held');
    });

    /**
     * 0.2.59 — where `parent_anchor` points when the nearest ancestor LOST.
     *
     * A collision loser keeps shaping the nesting below it but owns no row, so a
     * child cannot name it. The child re-parents onto the nearest ancestor that
     * does own one — here `Root`. What it must never do is name the anchor string
     * anyway: that string resolves to the WINNER, a heading elsewhere in the page,
     * and the outline then nests the child under its own uncle.
     */
    it('a child of a collision loser re-parents onto the nearest ancestor that owns a row', async () => {
      await index(
        'losers.md',
        ['# Root', '', dup, '## B', '', 'B BODY', '', dup, '## D', '', 'D BODY', '', '### E', '', 'E BODY', ''].join(
          '\n',
        ),
      );

      const parentOf = (heading: string) =>
        (
          db.prepare('SELECT parent_anchor AS p FROM section_index WHERE heading_text = ?').get(heading) as
            | { p: string | null }
            | undefined
        )?.p;

      // `D` lost the collision to `B`, so `dupdupdu` is B's row.
      expect(sectionItem(await core.getSections({ anchors: ['dupdupdu'] })).heading_text).toBe('B');
      expect(parentOf('E')).toBe(anchorOf('Root'));
      expect(parentOf('E')).not.toBe('dupdupdu');

      // And the tree agrees: E is a child of Root, not of B.
      const outline = await core.getPageOutline({ rootId: 'pages', path: 'losers.md' });
      const root = outline.sections[0]!;
      expect(root.heading).toBe('Root');
      expect(root.children?.map((c) => c.heading)).toContain('E');
      expect(root.children?.find((c) => c.heading === 'B')?.children).toBeUndefined();
    });

    /**
     * The same edge on the SEARCH side, where the breadcrumb is derived by
     * climbing `parent_anchor`. A cross-page loser's children name an anchor
     * belonging to another page entirely.
     */
    it('a derived headingPath stops at the page boundary', async () => {
      await index('aaa.md', ['# ARoot', '', dup, '## SharedA', '', 'a body', ''].join('\n'));
      await index(
        'zzz.md',
        ['# ZRoot', '', dup, '## SharedZ', '', 'z body', '', '### Child', '', 'CHILD NEEDLE', ''].join('\n'),
      );

      const hits = await core.searchPages({ query: 'CHILD NEEDLE', rootId: 'pages', mode: 'map' });
      if (hits.mode !== 'map') throw new Error('expected a map response');
      const hit = hits.items.find((r) => r.path === 'zzz.md');

      // `SharedZ` lost `dupdupdu` to `aaa.md`, so `Child`'s parent has no row and
      // the chain ends there. Short is the honest answer; what it must never do is
      // follow the anchor off-page and report `aaa.md`'s headings as ancestors of a
      // section on `zzz.md`.
      expect(hit?.headingPath).toEqual(['Child']);
      expect(hit?.headingPath).not.toContain('SharedA');
      expect(hit?.headingPath).not.toContain('ARoot');
    });
  });
  /**
   * 0.2.46 — `section_index.body`, the write side of the materialized column.
   *
   * These read the COLUMN directly rather than going through `get_sections`,
   * and that is deliberate: where the read path takes its content from is an
   * open question in the specification, so a test that asserted the column by
   * way of `get_sections` would silently pin an answer to it. What is settled is
   * that the indexer must fill the column on every upsert — a column with no
   * write side is a bug, not an intermediate state.
   */
  describe('the indexer materializes section content', () => {
    function bodyOf(heading: string): string {
      const row = db.prepare('SELECT body FROM section_index WHERE heading_text = ?').get(heading) as
        | { body: string }
        | undefined;
      if (!row) throw new Error(`no indexed section titled ${heading}`);
      return row.body;
    }

    it('stores the section as authored — no heading line, no anchor line', async () => {
      await index(
        'authored.md',
        ['# Top', '', '## Alpha', '', 'ALPHA BODY LINE', '', '## Beta', '', 'BETA BODY LINE', ''].join('\n'),
      );

      const alpha = bodyOf('Alpha');
      expect(alpha).toContain('ALPHA BODY LINE');
      // Its own heading, and the anchor comment the indexer minted above it.
      expect(alpha).not.toContain('## Alpha');
      expect(alpha).not.toMatch(/<!--\s*anchor:/);
      // The next section's heading and anchor line belong to the next section.
      expect(alpha).not.toContain('BETA BODY LINE');
      expect(alpha).not.toContain('## Beta');
    });

    it('stores the RAW text, not the normalized hash input', async () => {
      // `normalizeContent` strips XML tags with their contents, bold/emphasis
      // markers and backticks, then lowercases and collapses whitespace. Every
      // one of those survives here, which is what makes this the content rather
      // than a second rendering of the hash.
      await index(
        'raw.md',
        [
          '# Top',
          '',
          '## Raw',
          '',
          'Some **bold** and `code` and an [anchor](./x.md) link.',
          '',
          '<inline_mention type="dto" slug="thing"/>',
          '',
        ].join('\n'),
      );

      const body = bodyOf('Raw');
      expect(body).toContain('**bold**');
      expect(body).toContain('`code`');
      expect(body).toContain('[anchor](./x.md)');
      expect(body).toContain('<inline_mention type="dto" slug="thing"/>');
    });

    it('keeps a heading with an empty body as a real row — the collection is not sparse', async () => {
      await index('sparse.md', ['# Top', '', '## Empty', '', '## After', '', 'after body', ''].join('\n'));

      const row = db.prepare('SELECT anchor, body FROM section_index WHERE heading_text = ?').get('Empty') as
        | { anchor: string; body: string }
        | undefined;
      expect(row).toBeDefined();
      expect(row!.anchor).toMatch(/^[a-z0-9]{6,12}$/);
      expect(row!.body.trim()).toBe('');
    });

    it('refreshes the column on re-index — the conflict path writes it too', async () => {
      await index('edited.md', ['# Top', '', '## Edited', '', 'FIRST CONTENT', ''].join('\n'));
      const anchor = anchorOf('Edited');
      expect(bodyOf('Edited')).toContain('FIRST CONTENT');

      // Re-index the SAME anchor: the upsert takes ON CONFLICT, not INSERT.
      const raw = await pages.read('edited.md');
      await index('edited.md', raw.body.replace('FIRST CONTENT', 'SECOND CONTENT'));

      expect(anchorOf('Edited')).toBe(anchor);
      expect(bodyOf('Edited')).toContain('SECOND CONTENT');
      expect(bodyOf('Edited')).not.toContain('FIRST CONTENT');
    });
  });

  /**
   * 0.2.75 — an anchor line belongs to exactly one section: the one it names.
   *
   * The bug these cover was worth exactly one line and cascaded from there. The
   * next heading's anchor comment fell inside the PREVIOUS section's range, so
   * it left in the body on read, came back in the content on write, and after
   * the next indexing pass stood on the page twice — once as prose in the
   * section above, once as the heading's own anchor.
   */
  describe('the anchor line of the NEXT section is never in this one', () => {
    it('keeps a neighbour\'s anchor comment out of the indexed body', async () => {
      await index(
        'own.md',
        ['# Top', '', '## Alpha', '', 'ALPHA BODY', '', '## Beta', '', 'BETA BODY', ''].join('\n'),
      );
      // Second pass: now every heading HAS an anchor comment on disk, which is
      // the only state in which the boundary can be got wrong.
      await index('own.md', await pages.read('own.md').then((p) => p.body));

      const alpha = sectionItem(await core.getSections({ anchors: [anchorOf('Alpha')] }));
      expect(alpha.body).toContain('ALPHA BODY');
      expect(alpha.body).not.toContain('anchor:');
    });

    it('cuts the WHOLE stacked block, not just the anchor that owns the heading', async () => {
      const orphan = '<!-- anchor: orphanaa -->';
      await index(
        'block.md',
        [
          '# Top',
          '',
          '## Alpha',
          '',
          'ALPHA BODY',
          '',
          orphan,
          '<!-- anchor: betaown1 -->',
          '## Beta',
          '',
          'BETA BODY',
          '',
        ].join('\n'),
      );

      /**
       * The nearest comment owns the heading; the one above it owns nothing.
       * But an orphan is not the previous section's CONTENT either — it sits in
       * the gap between two sections, so the range stops above the whole block.
       */
      const alpha = sectionItem(await core.getSections({ anchors: [anchorOf('Alpha')] }));
      expect(alpha.body).toContain('ALPHA BODY');
      expect(alpha.body).not.toContain('orphanaa');
      expect(alpha.body).not.toContain('betaown1');
      expect(anchorOf('Beta')).toBe('betaown1');
    });

    it('keeps it out of a SUBTREE read too, where the child is its own item', async () => {
      await index(
        'subtree.md',
        [
          '# Top',
          '',
          '## Alpha',
          '',
          'ALPHA BODY',
          '',
          '### Alpha child',
          '',
          'CHILD BODY',
          '',
          '## Beta',
          '',
          'BETA BODY',
          '',
        ].join('\n'),
      );
      await index('subtree.md', await pages.read('subtree.md').then((p) => p.body));

      const result = await core.getSections({ anchors: [anchorOf('Alpha')], includeSubtree: true });
      // 0.2.84 — the subtree widens the SET of items: Alpha's own body, then the
      // child as its own item. Beta is a sibling and is not expanded.
      expect(result.results.map((i) => i.anchor)).toEqual([anchorOf('Alpha'), anchorOf('Alpha child')]);
      const [alpha, child] = result.results as SectionResultItem[];
      expect(alpha!.body).toContain('ALPHA BODY');
      expect(alpha!.body).not.toContain('CHILD BODY');
      // Neither the child's anchor comment nor Beta's leaks into a body — every
      // body ends at the START of the next heading's anchor block (`ownEndOf`),
      // not at the heading LINE, so no item carries the identity of the one
      // after it.
      expect(alpha!.body).not.toContain(anchorOf('Alpha child'));
      expect(child!.body).toContain('CHILD BODY');
      expect(child!.body).not.toContain('BETA BODY');
      expect(child!.body).not.toContain(anchorOf('Beta'));
    });

    /**
     * The other edge of the same walk. Crossing a BLOCK of anchor lines is only
     * safe while "an anchor line" means a whole line: a sentence that merely
     * quotes the syntax, sitting immediately above the next section's comment,
     * would otherwise be read as part of that block and silently pushed out of
     * the previous section's body — a line of the author's prose lost from the
     * indexed content, from `get_sections`, and from what a `replace` overwrites.
     */
    it('does not swallow a line of PROSE that merely quotes the syntax', async () => {
      const quoting = 'Every heading carries a <!-- anchor: k3n9q1z8 --> above it.';
      await index(
        'prose.md',
        [
          '# Top',
          '',
          '## Alpha',
          '',
          'ALPHA BODY',
          quoting,
          '<!-- anchor: betaown2 -->',
          '## Beta',
          '',
          'BETA BODY',
          '',
        ].join('\n'),
      );

      const alpha = sectionItem(await core.getSections({ anchors: [anchorOf('Alpha')] }));
      expect(alpha.body).toContain(quoting);
      expect(alpha.body).not.toContain('betaown2');
      expect(anchorOf('Beta')).toBe('betaown2');
    });
  });
});
