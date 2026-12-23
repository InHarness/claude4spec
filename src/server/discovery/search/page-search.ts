/**
 * M39 — `search_pages`, the replacement for grepping the specification.
 *
 * This is the one intention the entity graph CANNOT serve: by definition it
 * looks for what fell out of the graph — a bare HTTP path written in prose, a
 * DTO named in a sentence and never tagged. So `regex` is first-class, not a
 * bolt-on.
 *
 * There is no full-text index in this project (no FTS table exists in any
 * migration), so this is an honest disk scan across the roots. That cost is the
 * reason the mode ladder exists and the reason the default limit is not infinite.
 *
 * 0.2.40 — reworked, with breaking contract changes:
 *
 *   - The modes are a LADDER of cost: `count` then `map` then `hits`. There is
 *     no fourth rung and there is no `pages` mode; a caller that wants "give me
 *     the section" goes to `get_sections` with the anchor this hands back. The
 *     default moved from `hits` to `map`, so the cheap identity answer is what
 *     you get for not choosing.
 *   - The unit of a HIT is a SECTION; the unit of a MATCH is still a line. Two
 *     matches in one section collapse into one hit carrying `matchCount`, and no
 *     two hits ever share an `anchor`. Per-line hits made a page-wide term
 *     return the same section thirty times and pushed everything else past the
 *     window.
 *   - Enumeration ORDER is part of the contract: `(rootId, path, line_start)`
 *     ascending, tie-broken by anchor. A declared order is what makes a full
 *     `limit`/`offset` traversal return each hit exactly once; "some
 *     deterministic tie-break" did not, because `score` collided constantly and
 *     the resolution was never stated.
 *   - Three cost valves narrow the scan before it happens, at three
 *     granularities: `rootId` (coarse), then `pathInclude`/`pathExclude` (which
 *     rejects a page before its bytes are read), then `anchors` (sharpest, a
 *     named set of sections).
 *
 * Hit IDENTITY degrades with the root, it is not gated by it: a section-indexed
 * root answers with an `anchor`, a root without an index collapses per PAGE and
 * answers without one. Both are addressable; one is just coarser.
 */

import type { Database } from 'better-sqlite3';
import matter from 'gray-matter';
import { frontmatterInnerLines } from '../../../shared/section-parser.js';
import { invalidArgument } from '../errors.js';
import type { PageSource } from '../page-source.js';
import { DEFAULT_LIMITS, resolvePageRequest } from '../pagination.js';
import { fitToBudget, MAX_HUNK_CHARS } from '../budget.js';
import { startSearchBudget } from './guards.js';
import { compileLineRegex, lineQueryLocator } from './line-pattern.js';
import type { RootSet } from '../roots.js';
import type { SearchPageHit, SearchPagesInput, SearchPagesResult } from '../types.js';

/**
 * How many lines of a page are matched as one charge to the pattern budget, and
 * how often the budget is checked within a page.
 *
 * The budget's natural checkpoint here is the PAGE — the unit this operation
 * opens, filters and rejects by, and the analogue of `search_entities`' "between
 * entities". But a single page can be tens of thousands of lines, so a per-page
 * check alone would let one pathological file overrun the whole budget; and a
 * charge per LINE means two clock reads for every line of the corpus. This is
 * the compromise, and it is deliberately coarse: one timed `budget.run` per 256
 * lines of matching, and the worst-case overrun is 256 lines of matching.
 *
 * 2.2.30 — only the matching inside `budget.run` is charged. Listing the roots,
 * reading a page and the bookkeeping of a hit happen outside it, so a slow disk
 * or a loaded machine never ends a run whose pattern is cheap (M39 `natn4nos`).
 */
const BUDGET_CHECK_EVERY_LINES = 256;

export async function searchPages(
  db: Database,
  pages: PageSource,
  roots: RootSet,
  input: SearchPagesInput,
  budgetMs?: number,
): Promise<SearchPagesResult> {
  const matcher = buildMatcher(input);
  const budget = startSearchBudget('search_pages', budgetMs);
  const pathFilter = buildPathFilter(input);
  const targets = input.rootId ? [roots.require(input.rootId, 'search_pages')] : [...roots.all];
  /**
   * 0.2.40 — `map`, not `hits`.
   *
   * The rung a caller lands on by NOT choosing should be the one that answers
   * "where is this" without paying to carry the prose. Defaulting to `hits`
   * meant every incidental search shipped full bodies into a context that
   * usually wanted a list of anchors to feed `get_sections`.
   */
  const mode = input.mode ?? 'map';
  const context = resolveContext(input.context);
  const anchorFilter = input.anchors && input.anchors.length > 0 ? new Set(input.anchors) : null;

  let matches = 0;
  /** One accumulator per (root, path, anchor-or-none): a hit is a SECTION, not a line. */
  const bySection = new Map<string, HitAccumulator>();

  for (const root of targets) {
    /*
     * The anchor index is the largest allocation on this path — every section
     * row of the root, materialized up front. Unlike before 0.2.40 it is loaded
     * even for `count`: the unit being counted is now a section, so a count that
     * skipped the index would be counting something the other two rungs do not
     * report. A ladder whose bottom rung answers a different question from the
     * two above it is not a ladder. The file scan dominates the cost regardless;
     * this is one indexed SELECT per root.
     */
    // 2.1.8: every page root has a section index.
    const anchors = anchorIndex(db, root.id);

    for (const rel of await safeList(pages, root.id)) {
      // BETWEEN pages: the budget holds only the pattern execution of the pages
      // before this one. Rejecting a path is not charged — it does not execute
      // the caller's pattern, and its wall time is the scope valves' business.
      budget.assertNotExhausted();
      // Valve 2: reject the page BEFORE opening it. The point of a path filter
      // is to not pay for the read, so it cannot live after `readBody`.
      if (!pathFilter(rel)) continue;

      const pageAnchors = anchors?.filter((a) => a.path === rel) ?? null;
      if (anchorFilter && !pageAnchors?.some((a) => anchorFilter.has(a.anchor))) continue;

      let content: string;
      let frontmatterLines: string[] = [];
      try {
        // Frontmatter-stripped: a match's line has to be comparable with the
        // section index's line ranges, or the anchor attached to it is wrong.
        // The frontmatter is searched too (2.0.0), from the same one read —
        // it lies outside every section, so a match there is a PAGE-level hit.
        const raw = await pages.read(root.id, rel);
        // The body exactly as `readBody` gives it (gray-matter — the section
        // index's coordinate space); the frontmatter block from the section
        // parser. Not gray-matter's `.matter`: its string cache drops that field
        // on a repeated input.
        content = matter(raw).content;
        frontmatterLines = frontmatterInnerLines(raw);
      } catch {
        continue;
      }
      if (!anchorFilter && frontmatterLines.length > 0) {
        // Pattern execution — charged to the budget. Everything after it is
        // bookkeeping and is not.
        const fmMatches = budget.run(() => frontmatterLines.filter((text) => matcher(text)).length);
        if (fmMatches > 0) {
          matches += fmMatches;
          const key = `${root.id} ${rel}`;
          let acc = bySection.get(key);
          if (!acc) {
            acc = { kind: 'page', rootId: root.id, path: rel, sortLine: 0, matchCount: 0, matchLines: [] };
            bySection.set(key, acc);
          }
          // Counted, never hunked: the hunk coordinates are the body's. The
          // content of a page-level hit is read with `get_page`.
          acc.matchCount += fmMatches;
        }
      }
      const lines = content.split('\n');
      for (let from = 0; from < lines.length; from += BUDGET_CHECK_EVERY_LINES) {
        // BETWEEN match units: never inside a timed chunk.
        if (from > 0) budget.assertNotExhausted();
        const to = Math.min(from + BUDGET_CHECK_EVERY_LINES, lines.length);
        // Only the pattern execution is charged; the 0-based indexes it returns
        // are turned into hits below, outside the budget.
        const matched = budget.run(() => {
          const found: number[] = [];
          for (let i = from; i < to; i++) if (matcher(lines[i] ?? '')) found.push(i);
          return found;
        });
        for (const i of matched) {
          const line = i + 1;
          const section = pageAnchors ? innermost(pageAnchors, line) : undefined;
          // Valve 3: the sharpest one — only the named sections count at all.
          if (anchorFilter && !(section && anchorFilter.has(section.anchor))) continue;
          matches++;

          const key = section ? `${root.id} ${rel} ${section.anchor}` : `${root.id} ${rel}`;
          let acc = bySection.get(key);
          if (!acc) {
            acc = {
              kind: section ? 'section' : 'page',
              rootId: root.id,
              path: rel,
              anchor: section?.anchor,
              heading: section?.headingText,
              headingPath: section?.headingPath,
              // The SORT key: a section sorts by where the section starts, a page
              // by its first match. Both are stable across calls, which is what
              // `offset` stands on.
              sortLine: section ? section.start : line,
              matchCount: 0,
              matchLines: [],
            };
            bySection.set(key, acc);
          }
          acc.matchCount++;
          if (mode === 'hits') acc.matchLines.push(line);
        }
      }
    }
  }

  const ordered = [...bySection.values()].sort(compareHits);

  if (mode === 'count') {
    /**
     * Both sums, because they answer different questions and the difference is
     * exactly what changed in 0.2.40: `total` is how many HITS a full traversal
     * would enumerate (so it agrees with `map`/`hits` pagination), `matches` is
     * how many lines matched.
     */
    return { mode: 'count', total: ordered.length, matches };
  }

  /*
   * Slice BEFORE rendering, which is why this does not call `paginate`.
   *
   * `paginate` takes an already-rendered array, and rendering is the expensive
   * half here: a query matching five hundred sections would cut five hundred
   * hits' worth of hunks out of the page bodies and then throw all but twenty
   * away. The window is the only part anyone reads, so it is the only part
   * built. The budget rule is unchanged — `fitToBudget` is the same width cut
   * `paginate` applies, over the same window it would have produced.
   */
  const { limit, offset } = resolvePageRequest(input, DEFAULT_LIMITS.searchPages);
  const window = ordered.slice(offset, offset + limit);
  const rows: SearchPageHit[] = [];
  const readBodyLines = makeBodyReader(pages);
  for (const acc of window) {
    const row: SearchPageHit = {
      kind: acc.kind,
      rootId: acc.rootId,
      path: acc.path,
      ...(acc.anchor !== undefined ? { anchor: acc.anchor } : {}),
      ...(acc.heading !== undefined ? { heading: acc.heading } : {}),
      ...(acc.headingPath !== undefined ? { headingPath: acc.headingPath } : {}),
      matchCount: acc.matchCount,
    };
    if (mode !== 'hits') {
      rows.push(row);
      continue;
    }
    /*
     * The body is re-read rather than retained.
     *
     * An accumulator holding its page's `lines` would keep the full text of
     * every page that matched alive for the whole scan — a search for a common
     * word across every root would hold the entire corpus in memory at once,
     * where the operation used to hold a couple of hundred characters per hit.
     * Only the window is ever rendered, so only the window's pages are needed,
     * and adjacent sections of one page share the read below.
     */
    const body = await readBodyLines(acc.rootId, acc.path);
    // The fragment computation of `hits` is charged to the pattern budget (M39
    // `natn4nos`); the read above is not.
    const { hunks, omittedChars } = budget.run(() => buildHunks(acc, context, body));
    rows.push({ ...row, hunks, omittedChars });
  }
  const items = fitToBudget(rows);
  const page = {
    items,
    total: ordered.length,
    hasMore: offset + items.length < ordered.length,
    truncated: items.length < rows.length,
  };
  return mode === 'hits' ? { ...page, mode: 'hits' } : { ...page, mode: 'map' };
}

interface HitAccumulator {
  kind: 'section' | 'page';
  rootId: string;
  path: string;
  anchor?: string;
  heading?: string;
  headingPath?: string[];
  sortLine: number;
  matchCount: number;
  /** 1-based line numbers of the matches, ascending. Only filled in `hits` mode. */
  matchLines: number[];
}

/**
 * THE enumeration order, and it is a contract rather than an implementation
 * detail: `(rootId, path, line_start)` ascending, then `anchor`.
 *
 * `offset` is only meaningful over a total order. The previous sort was by a
 * positional `score` that collided for every hit on the same line number of
 * different pages, and the documented tie-break was "deterministic" without
 * saying deterministic BY WHAT — so two calls could legitimately disagree, and a
 * paging caller would skip or repeat rows through no fault of its own.
 */
function compareHits(a: HitAccumulator, b: HitAccumulator): number {
  return (
    a.rootId.localeCompare(b.rootId) ||
    a.path.localeCompare(b.path) ||
    a.sortLine - b.sortLine ||
    (a.anchor ?? '').localeCompare(b.anchor ?? '')
  );
}

/**
 * Context windows around each match, MERGED where they overlap or touch.
 *
 * No line is ever emitted twice: two matches three lines apart with
 * `context: 2` are one block, not two blocks sharing four lines. Emitting them
 * twice would spend the ceiling on a copy and make `omittedChars` a lie about
 * how much of the section the caller has actually seen.
 */
function buildHunks(
  acc: HitAccumulator,
  context: number,
  lines: readonly string[],
): { hunks: string[]; omittedChars: number } {
  const spans: Array<{ start: number; end: number }> = [];
  for (const line of acc.matchLines) {
    const start = Math.max(line - context, 1);
    const end = Math.min(line + context, lines.length);
    const last = spans[spans.length - 1];
    // `<= last.end + 1` merges ADJACENT spans too, not only overlapping ones —
    // a one-line gap between two blocks is noise, not structure.
    if (last && start <= last.end + 1) last.end = Math.max(last.end, end);
    else spans.push({ start, end });
  }

  let omittedChars = 0;
  const hunks = spans.map((span) => {
    const text = lines.slice(span.start - 1, span.end).join('\n');
    if (text.length <= MAX_HUNK_CHARS) return text;
    omittedChars += text.length - MAX_HUNK_CHARS;
    return text.slice(0, MAX_HUNK_CHARS);
  });
  return { hunks, omittedChars };
}

/**
 * One-entry cache, which is all the ordering needs: hits are enumerated by
 * `(rootId, path, …)`, so every section of a page arrives consecutively and a
 * page is read exactly once per window.
 */
function makeBodyReader(pages: PageSource): (rootId: string, path: string) => Promise<string[]> {
  let last: { key: string; lines: string[] } | null = null;
  return async (rootId, path) => {
    const key = `${rootId} ${path}`;
    if (last?.key === key) return last.lines;
    let lines: string[] = [];
    try {
      lines = (await pages.readBody(rootId, path)).split('\n');
    } catch {
      // The page was readable moments ago during the scan; if it is not now,
      // the hit's identity still stands — it just comes back without hunks.
    }
    last = { key, lines };
    return lines;
  };
}

function resolveContext(raw: number | undefined): number {
  if (raw === undefined) return 0;
  if (!Number.isInteger(raw) || raw < 0) {
    throw invalidArgument(
      `context must be a non-negative integer (got ${String(raw)})`,
      'omit context for the matching lines alone, or pass e.g. context: 2',
    );
  }
  return raw;
}

/**
 * Valve 2 — `pathInclude` / `pathExclude`, evaluated against the page path
 * before the page is opened.
 */
function buildPathFilter(input: SearchPagesInput): (rel: string) => boolean {
  const compile = (pattern: string | undefined, name: string): RegExp | null => {
    if (pattern === undefined) return null;
    try {
      return new RegExp(pattern);
    } catch (err) {
      throw invalidArgument(
        `invalid ${name}: ${(err as Error).message}`,
        `${name} is a JavaScript regular expression body without delimiters, e.g. "^modules/"`,
      );
    }
  };
  const include = compile(input.pathInclude, 'pathInclude');
  const exclude = compile(input.pathExclude, 'pathExclude');
  if (!include && !exclude) return () => true;
  return (rel) => (!include || include.test(rel)) && (!exclude || !exclude.test(rel));
}

function buildMatcher(input: SearchPagesInput): (line: string) => boolean {
  if (input.regex && input.query) {
    throw invalidArgument(
      'search_pages takes either query or regex, not both',
      'search_pages({ query: "text" }) for a phrase, search_pages({ regex: "^GET /v1/" }) for a pattern',
    );
  }
  if (input.regex) {
    // The line dialect (M39 `dd1hre2r`, `natn4nos`) is compiled in ONE place,
    // shared with the hits view of the artifact read contract: length ceiling
    // first, then the line-crossing probes, then compilation with `i`.
    const re = compileLineRegex(input.regex, {
      operation: 'search_pages',
      acrossHint: 'search for one line alone, then follow the anchor with get_sections to read across the boundary',
    });
    return (line) => re.test(line);
  }
  const query = input.query?.trim();
  if (!query) {
    throw invalidArgument(
      'search_pages requires query or regex',
      'search_pages({ query: "checkout" }) or search_pages({ regex: "POST /orders" })',
    );
  }
  const locate = lineQueryLocator(query);
  return (line) => locate(line) !== null;
}

async function safeList(pages: PageSource, rootId: string): Promise<string[]> {
  try {
    return await pages.list(rootId);
  } catch {
    return [];
  }
}

interface AnchorRow {
  path: string;
  anchor: string;
  start: number;
  end: number;
  headingText: string;
  parentAnchor: string | null;
  /** Derived from `parentAnchor`, not stored — see `withHeadingPaths`. */
  headingPath: string[];
}

/**
 * The heading columns come along for the ride: `heading_text` and `parent_anchor`
 * are already stored on every row, so a map row can carry the breadcrumb without a
 * second query and without re-parsing any markdown.
 *
 * 0.2.59 — the breadcrumb is DERIVED here rather than read from a column.
 * `section_index.heading_path` is gone: it slash-joined the ancestor chain into one
 * TEXT field, where the separator was also a legal content character, so any heading
 * containing a `/` split into two elements on the way out. `get_page_outline`
 * replaced it with position in a tree — but a search hit is not a tree. Hits are a
 * flat list scattered across many pages, so there is no position for the field to
 * become, and it stays. It is a known debt carried deliberately, not a design win:
 * the array is now built from the one carrier of the parent relation instead of from
 * a lossy encoding of it.
 *
 * The walk is free of extra I/O: this function already loads EVERY section row of the
 * root, so the ancestor of any row is a map lookup away.
 */
function anchorIndex(db: Database, rootId: string): AnchorRow[] {
  const rows = db
    .prepare(
      `SELECT page_path AS path, anchor, line_start AS start, line_end AS end,
              heading_text AS headingText, parent_anchor AS parentAnchor
         FROM section_index WHERE rootId = ? ORDER BY page_path, line_start`,
    )
    .all(rootId) as Array<Omit<AnchorRow, 'headingPath'>>;
  return withHeadingPaths(rows);
}

/**
 * The ancestor chain of every row, innermost LAST, the section's own heading included
 * — the order the slash-joined column used to serialize in.
 *
 * Cycles cannot occur (a parent is always an earlier row on the same page), but the
 * walk is bounded by the row count anyway: this reads whatever the index holds, and a
 * read path is not the place to trust an invariant it does not itself enforce.
 *
 * The climb stops at the page boundary, the same rule `buildOutline` applies to the
 * tree. `parent_anchor` can point off-page: an anchor is unique across the whole
 * root, so a heading whose anchor was already claimed by another page gets no row of
 * its own while its children still name it. Following that edge would splice a
 * foreign page's headings into the breadcrumb in place of the real ones.
 */
function withHeadingPaths(rows: readonly Omit<AnchorRow, 'headingPath'>[]): AnchorRow[] {
  const byAnchor = new Map(rows.map((r) => [r.anchor, r] as const));
  return rows.map((row) => {
    const path: string[] = [];
    let cursor: Omit<AnchorRow, 'headingPath'> | undefined = row;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor.anchor)) {
      seen.add(cursor.anchor);
      path.unshift(cursor.headingText);
      const parent: Omit<AnchorRow, 'headingPath'> | undefined = cursor.parentAnchor
        ? byAnchor.get(cursor.parentAnchor)
        : undefined;
      cursor = parent && parent.path === row.path ? parent : undefined;
    }
    return { ...row, headingPath: path };
  });
}

/**
 * The section whose OWN range contains `line`. 2.0.0: `section_index` stores own
 * bodies (`line_start` = top of the anchor block, `line_end` = end of the own
 * body), so ranges no longer nest and at most one contains a line; the
 * narrowest-wins rule stays as a guard. A line inside NO range — the preamble,
 * the body of a heading without an anchor — is a PAGE-level hit.
 */
function innermost(rows: readonly AnchorRow[], line: number): AnchorRow | undefined {
  let best: AnchorRow | undefined;
  for (const row of rows) {
    if (line < row.start || line > row.end) continue;
    if (!best || row.end - row.start < best.end - best.start) best = row;
  }
  return best;
}
