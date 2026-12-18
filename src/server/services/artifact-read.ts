/**
 * 0.2.40 — the artifact READ family: one window, one degradation marker, one
 * error taxonomy, for all three artifact kinds (brief, patch, plan).
 *
 * Why this module exists rather than three near-copies: the family's four
 * positions (`list_<kind>s`, `get_<kind>` with a window, `search_<kind>s`, the
 * response budget) are a contract about the KIND, not about the mechanism. A
 * kind declares what it answers for each position; it does not get to invent its
 * own variant of the codes or its own shape of window. An asymmetry between
 * kinds is a specification error exactly when it is UNWRITTEN — so `n/a` with a
 * reason is a legal, sufficient answer, and silence is not.
 *
 * The one substantive difference from `get_page`: an artifact has a line window
 * and `get_page` has none. 2.1.8: every page root is section-indexed, so a cut
 * page read resumes only through `get_page_outline` + `get_sections`. Artifacts
 * (briefs, patches, plans) NEVER enter `section_index` — their kinds do not
 * select `m06-section-indexer` — so `range` is their only resume path: it is
 * always allowed and `truncationHint` always points at it.
 */

import matter from 'gray-matter';
import {
  DEFAULT_BUDGET_CHARS,
  HUNK_WINDOW_CHARS,
  MAX_ANCHORS_PER_CALL,
  MAX_PATTERN_CHARS,
  truncateText,
} from '../discovery/budget.js';
import { isDiscoveryError } from '../discovery/errors.js';
import { MAX_LIMIT, resolvePageRequest } from '../discovery/pagination.js';
import { lineQueryLocator, lineRegexLocator, type LineLocator } from '../discovery/search/line-pattern.js';
import { hashContent } from './artifact-content.js';
import { ARTIFACT_READ_FAMILY, type ArtifactKind, type ArtifactReadFamily } from './artifact-registry.js';
import { DomainError } from './tags.js';
import { headingPathOf, parseSections, type SectionParseResult } from '../../shared/section-parser.js';

/** A 1-based inclusive line window, 1-based and inclusive at both ends. */
export interface ArtifactRange {
  start: number;
  end: number;
}

/**
 * 2.1.48 (M36 `r2nekhf5`) — which rendering of `get_<kind>` a hint is written
 * for. The window is the same in every channel; its SPELLING is not: a tool
 * caller passes `range: { start, end }`, the `rest` rendering (the detail
 * route's `view=operation` projection) retries with `?view=operation&range=a-b`.
 * A hint in the other channel's spelling would propose a call this channel
 * cannot make (`n9qp5ja7`).
 */
export type ArtifactReadChannel = 'tool' | 'rest';

export interface ArtifactReadContext {
  /**
   * The artifact's name in refusals and hints — `'<kind> \'<path>\''`. An
   * artifact read passes its `ArtifactKind`; a reader of another artifact (the
   * run's input of a system root, read by `get_run_input`) passes a neutral
   * name. It never selects behaviour.
   */
  kind: ArtifactKind | (string & {});
  path: string;
  /**
   * The operation the caller called, named in refusals that cite it (pattern
   * limits, the LINE dialect). Omitted = `get_<kind>`. A tool that reads under
   * the contract but is not `get_<kind>` (`get_run_input`) passes its own name,
   * so no refusal proposes a call the caller cannot make (`n9qp5ja7`).
   */
  operation?: `get_${string}`;
  /** Omitted = `tool`. */
  channel?: ArtifactReadChannel;
  /**
   * 2.2.10 (M36 `wdrh3hm0`) — the response budget of `readArtifact`, in
   * characters of serialized JSON. Omitted = `DEFAULT_BUDGET_CHARS`; a test
   * lowers it instead of building a 50 000-character fixture.
   */
  budgetChars?: number;
}

/** The window `{ start, end }` written the way the caller's channel passes it. */
function rangeSpelling(channel: ArtifactReadChannel | undefined, start: number, end: number): string {
  return channel === 'rest'
    ? `?view=operation&range=${start}-${end}`
    : `range: { start: ${start}, end: ${end} }`;
}

/**
 * 2.2.10 (M36 `9ughe5kw`) — a LIST of contract windows written the way the
 * caller's channel passes it: tool `range: [{ start, end, offset? }, …]`, rest
 * `?view=operation&range=a-b,c-d` with an offset window spelled
 * `<start>:<offset>-<end>`. A refusal's hint is a ready argument, so it must be
 * one the caller's channel can send back unchanged.
 */
function rangeListSpelling(channel: ArtifactReadChannel | undefined, windows: ArtifactReadWindowArg[]): string {
  if (channel === 'rest') {
    const parts = windows.map((w) =>
      w.offset !== undefined ? `${w.start}:${w.offset}-${w.end}` : `${w.start}-${w.end}`,
    );
    return `?view=operation&range=${parts.join(',')}`;
  }
  const parts = windows.map((w) =>
    w.offset !== undefined
      ? `{ start: ${w.start}, end: ${w.end}, offset: ${w.offset} }`
      : `{ start: ${w.start}, end: ${w.end} }`,
  );
  return windows.length === 1 ? `range: ${parts[0]}` : `range: [${parts.join(', ')}]`;
}

export interface ArtifactWindowResult {
  content: string;
  truncated?: true;
  truncationHint?: string;
}

/**
 * The family's shared error codes.
 *
 * `IMMUTABLE_FIELD` is listed here even though this module never throws it: it
 * is the family's code, owned by the family, and the point of the list is that
 * no kind may answer a family concern with a code of its own invention. A
 * reader looking for "what does a brief throw that a plan does not" should find
 * the answer to be "nothing, for these".
 *
 * 2.2.10 (M36 `7ssg1zgg`) — `CONTENT_CHANGED` is the read contract's version
 * guard: a `hash` that no longer matches the whole file is refused with the
 * current hash. It is a family code, not a kind's.
 */
export const ARTIFACT_FAMILY_ERROR_CODES = ['IMMUTABLE_FIELD', 'INVALID_ARGUMENT', 'CONTENT_CHANGED'] as const;

/**
 * Apply a line window to an artifact's raw content.
 *
 * A range past the end of the file is REFUSED, and the refusal states the file's
 * size. `Array.prototype.slice` would clamp it to an empty string and answer 200
 * instead — which reads, to the caller, exactly like a window over blank lines.
 * A caller that cannot tell "you asked past the end" from "there is nothing
 * here" has no way to correct itself, and the size is the one number that makes
 * the next call obvious.
 */
export function applyArtifactRange(
  content: string,
  range: ArtifactRange | undefined,
  ctx: ArtifactReadContext,
): string {
  if (!range) return content;
  const { start, end } = range;
  const lines = content.split('\n');
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `invalid range { start: ${String(start)}, end: ${String(end)} } for ${ctx.kind} '${ctx.path}'`,
      `the window is 1-based and inclusive: ${rangeSpelling(ctx.channel, 1, 200)}`,
    );
  }
  if (start > lines.length) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `range starts at line ${start} but ${ctx.kind} '${ctx.path}' has ${lines.length} lines`,
      `read the tail with ${rangeSpelling(ctx.channel, Math.max(lines.length - 199, 1), lines.length)}`,
    );
  }
  return lines.slice(start - 1, end).join('\n');
}

/**
 * Apply the response budget to an artifact's content.
 *
 * The hint is UNCONDITIONAL, unlike `get_page`'s: an artifact has exactly one
 * way to be resumed, so there is no branch to get wrong and no possibility of
 * proposing a call this operation would refuse.
 */
export function budgetArtifactContent(
  content: string,
  ctx: ArtifactReadContext,
  budgetChars = DEFAULT_BUDGET_CHARS,
): ArtifactWindowResult {
  const lineCount = content.split('\n').length;
  const budgeted = truncateText(
    content,
    `${ctx.kind} '${ctx.path}' was truncated by the response budget — read it in windows with ` +
      `${rangeSpelling(ctx.channel, 1, 400)} and advance (the file has ${lineCount} lines).`,
    budgetChars,
  );
  if (!budgeted.truncated) return { content: budgeted.text };
  return { content: budgeted.text, truncated: true, truncationHint: budgeted.truncationHint };
}

/**
 * Window + budget in the order they must happen: narrow first, then measure.
 *
 * Reversed, a caller asking for a small window of a huge file would be told its
 * window was truncated when it was not.
 */
export function readArtifactWindow(
  content: string,
  range: ArtifactRange | undefined,
  ctx: ArtifactReadContext,
  budgetChars = DEFAULT_BUDGET_CHARS,
): ArtifactWindowResult {
  return budgetArtifactContent(applyArtifactRange(content, range, ctx), ctx, budgetChars);
}

/** Every kind in the registry answers this — `n/a` with a reason included. */
export function artifactReadFamily(kind: ArtifactKind): ArtifactReadFamily {
  return ARTIFACT_READ_FAMILY[kind];
}

/**
 * The `body` of a WINDOW, computed instead of re-parsed.
 *
 * The obvious implementation — `matter(window).content` — is wrong in two ways,
 * both reachable from an ordinary read. A window is an arbitrary line slice, so
 * its first line is frequently `---`: the frontmatter's own closing delimiter is
 * the natural start of a second page, and a body-level thematic break is `---`
 * too. `matter` then reads that as the START of a frontmatter block and either
 * swallows real body text into `data` (silent loss) or throws a raw YAML parser
 * error that surfaces as a 500 on a request that was perfectly valid.
 *
 * A window has no frontmatter to strip in the first place: the block belongs to
 * the file, and `frontmatter` is already parsed from the whole file above. So
 * the only question is how many of the window's own leading lines fall inside
 * that block, which is arithmetic — `startLine` against the block's extent.
 */
export function windowBody(whole: string, windowed: string, startLine: number): string {
  const fmLines = frontmatterLineCount(whole);
  if (fmLines === 0 || startLine > fmLines) return windowed;
  const drop = fmLines - startLine + 1;
  return windowed.split('\n').slice(drop).join('\n');
}

/**
 * 2.2.10 (M36 `0htz88vj`) — the artifact read CONTRACT: range × view × version
 * guard, one for every kind and every channel. It lives next to the older
 * window helpers above, which the kind services still use until they move
 * onto this function.
 */

/** One window of the contract: 1-based, inclusive, counted over the whole file. */
export interface ArtifactReadWindowArg {
  start: number;
  end: number;
  /** Character position on the window's first line; taken only from a `truncationHint`. */
  offset?: number;
}

/** A normalised window of the contract: merged, in line order, `offset` only when above 0. */
type ContractWindow = ArtifactReadWindowArg;

/**
 * The text of the first `count` lines of window `w`, its first line from the
 * window's `offset` (M36 `9ughe5kw`) — a window with an offset starts its
 * content at that character of its first line.
 */
function windowText(lines: string[], w: ContractWindow, count: number = w.end - w.start + 1): string {
  const taken = lines.slice(w.start - 1, w.start - 1 + count);
  if (taken.length > 0 && w.offset) taken[0] = taken[0]!.slice(w.offset);
  return taken.join('\n');
}

/** The contract's input — every parameter optional (M36 `9ughe5kw`). */
export interface ArtifactReadArgs {
  /** One window or a list of windows; absent = the whole file. */
  range?: ArtifactReadWindowArg | ArtifactReadWindowArg[];
  /** Outline view. */
  stat?: boolean;
  /** Hits view — literal pattern. */
  query?: string;
  /** Hits view — regular expression. */
  regex?: string;
  /** Paging of the hit list. */
  limit?: number;
  offset?: number;
  /** Version guard: sha256 of the whole file as the caller last read it. */
  hash?: string;
}

/** The header: the first position, always returned whole. */
export interface ArtifactReadHeader {
  path: string;
  /** sha256 of the whole file (frontmatter + body). */
  hash: string;
  /** Parsed from the whole file. */
  frontmatter: Record<string, unknown>;
  lines: number;
  chars: number;
}

export interface ArtifactReadWindow {
  /** The window as read; `offset` present when its content starts inside its first line. */
  range: ArtifactReadWindowArg;
  content: string;
  truncated?: true;
}

export interface ArtifactOutlineEntry {
  level: number;
  heading: string;
  anchor?: string;
  range: ArtifactRange;
  chars: number;
  children: ArtifactOutlineEntry[];
}

/**
 * One hit of the hits view (M36 `1qphdsdz`). `fragment` is the matching line
 * cut to `HUNK_WINDOW_CHARS` on each side of the match; `section` is the range
 * (subtree, as in `outline[]`) and anchor of the nearest outline section that
 * contains the line — a ready `range` for the next call.
 */
export interface ArtifactReadHit {
  line: number;
  headingPath: string[];
  fragment: string;
  section: { range: ArtifactRange; anchor?: string };
}

/** The contract's output (M36 `1qphdsdz`): `truncated` is always present. */
export interface ArtifactReadResult {
  header: ArtifactReadHeader;
  windows?: ArtifactReadWindow[];
  outline?: ArtifactOutlineEntry[];
  hits?: ArtifactReadHit[];
  truncated: boolean;
  truncationHint?: string;
}

function readHeader(content: string, ctx: ArtifactReadContext): ArtifactReadHeader {
  return {
    path: ctx.path,
    hash: hashContent(content),
    frontmatter: { ...(matter(content).data as Record<string, unknown>) },
    lines: content.split('\n').length,
    chars: content.length,
  };
}

/**
 * Read an artifact under the contract.
 *
 * Without `range` the content view is ONE window from the first line after the
 * frontmatter to the end of the file: the frontmatter is already in the header
 * (echo-free). Line numbers are the whole file's, as in the editor, so the
 * window's `range` is directly reusable in the next call.
 */
export function readArtifact(content: string, args: ArtifactReadArgs, ctx: ArtifactReadContext): ArtifactReadResult {
  assertSingleView(args, ctx);
  assertArtifactVersion(content, args.hash, ctx);
  const header = readHeader(content, ctx);
  const lines = content.split('\n');
  if (args.query !== undefined || args.regex !== undefined) {
    // The pattern is checked before the range: a refused pattern is refused
    // whatever the scope it would have run over.
    const locate = artifactLocator(args, ctx);
    const scope = args.range !== undefined ? contractWindows(args.range, ctx, lines) : undefined;
    return artifactHits(content, lines, header, locate, scope, args, ctx);
  }
  if (args.stat) {
    // M36 `9ughe5kw`: `range` is a scope, not only a content window — it
    // narrows every view, the outline included, so an outline larger than the
    // budget can be read on without a second parameter.
    const scope = args.range !== undefined ? contractWindows(args.range, ctx, lines) : undefined;
    // M36 `1qphdsdz`: the outline view is the header plus `outline[]`, and no
    // windows — `stat` asks for the map, not the content.
    return degradeOutlineView(header, artifactOutline(content, scope), scope, lines.length, ctx);
  }
  let ranges: ContractWindow[];
  const scoped = args.range !== undefined;
  if (args.range !== undefined) {
    ranges = contractWindows(args.range, ctx, lines);
  } else {
    const start = frontmatterLineCount(content) + 1;
    ranges = start > lines.length ? [] : [{ start, end: lines.length }];
  }
  const windows: ArtifactReadWindow[] = ranges.map((range) => ({
    range,
    content: windowText(lines, range),
  }));
  const whole: ArtifactReadResult = { header, windows, truncated: false };
  // M36 `1qphdsdz`: a read without parameters that fits the budget is the
  // header plus the whole body, and NO outline — a short artifact does not pay
  // for a map it does not need. The outline comes only with a cut.
  if (artifactResponseChars(whole) <= artifactReadBudget(ctx)) return whole;
  // M36 `wdrh3hm0`: over the budget the ladder is header → outline → windows.
  // The outline follows the scope, as in the outline view.
  const outline = artifactOutline(content, scoped ? ranges : undefined);
  return degradeContentView(header, outline, ranges, lines, scoped ? ranges : undefined, ctx);
}

/** How many entries an outline tree holds, at every depth. */
function outlineCount(outline: ArtifactOutlineEntry[]): number {
  return outline.reduce((n, e) => n + 1 + outlineCount(e.children), 0);
}

/**
 * The first `keep` entries of an outline in document (pre-)order, as a tree.
 * A prefix in document order holds the parent of every entry it holds, so the
 * cut outline is a tree in which each entry keeps its parent (M36 `wdrh3hm0`).
 * `omitted` is the first entry left out — where the read-on starts.
 */
function outlinePrefix(
  outline: ArtifactOutlineEntry[],
  keep: number,
): { outline: ArtifactOutlineEntry[]; omitted?: ArtifactOutlineEntry } {
  let left = keep;
  let omitted: ArtifactOutlineEntry | undefined;
  const take = (entries: ArtifactOutlineEntry[]): ArtifactOutlineEntry[] => {
    const out: ArtifactOutlineEntry[] = [];
    for (const e of entries) {
      if (left === 0) {
        omitted ??= e;
        break;
      }
      left--;
      out.push({ ...e, children: take(e.children) });
    }
    return out;
  };
  const tree = take(outline);
  return omitted ? { outline: tree, omitted } : { outline: tree };
}

/**
 * The largest `k` in `0…max` for which `fits(k)` holds, `0` when none does.
 * Cost grows with `k` (more entries or lines never cost less), so the search
 * is a bisection; the numbers inside a hint can shift the cost by a few
 * characters, so the result is settled downwards exactly.
 */
function largestFitting(max: number, fits: (k: number) => boolean): number {
  if (max <= 0) return 0;
  let lo = 0;
  let hi = max;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  while (lo > 0 && !fits(lo)) lo--;
  return lo;
}

/**
 * The read-on of a cut outline (M36 `wdrh3hm0`): the outline view (`stat`)
 * from the first omitted heading to the end of the scope — the windows of
 * `range` clipped to start at that heading, or the rest of the file. Sections
 * whose heading lies there are exactly the ones not yet listed.
 */
function outlineReadOn(
  omitted: ArtifactOutlineEntry,
  scope: ArtifactRange[] | undefined,
  lineCount: number,
  ctx: ArtifactReadContext,
): string {
  const from = omitted.range.start;
  const windows = (scope ?? [{ start: 1, end: lineCount }])
    .filter((w) => w.end >= from)
    .map((w) => ({ start: Math.max(w.start, from), end: w.end }));
  const first = windows.slice(0, MAX_ANCHORS_PER_CALL);
  const more = windows.length > first.length ? `, then the remaining ${windows.length - first.length} windows` : '';
  const spelled =
    ctx.channel === 'rest'
      ? `?view=operation&stat=true&${rangeListSpelling('rest', first).replace(/^\?view=operation&/, '')}`
      : `stat: true, ${rangeListSpelling('tool', first)}`;
  return `the outline was cut at the heading '${omitted.heading}' (line ${from}) — read the rest of it with ${spelled}${more}`;
}

/**
 * The outline view under the budget (M36 `wdrh3hm0`, K19): the header first and
 * whole, then the outline as a prefix of the tree in which every entry has its
 * parent; the hint reads on with `stat` from the first omitted heading.
 */
function degradeOutlineView(
  header: ArtifactReadHeader,
  outline: ArtifactOutlineEntry[],
  scope: ArtifactRange[] | undefined,
  lineCount: number,
  ctx: ArtifactReadContext,
): ArtifactReadResult {
  const whole: ArtifactReadResult = { header, outline, truncated: false };
  const budget = artifactReadBudget(ctx);
  // An empty outline omits nothing: only the header, guaranteed whole, can be over.
  if (outline.length === 0 || artifactResponseChars(whole) <= budget) return whole;
  const build = (keep: number): ArtifactReadResult => {
    const cut = outlinePrefix(outline, keep);
    return {
      header,
      outline: cut.outline,
      truncated: true,
      truncationHint: `${ctx.kind} '${ctx.path}' was cut by the response budget — ${outlineReadOn(cut.omitted!, scope, lineCount, ctx)}`,
    };
  };
  return build(largestFitting(outlineCount(outline) - 1, (k) => artifactResponseChars(build(k)) <= budget));
}

/**
 * The degradation of the content view (M36 `wdrh3hm0`, `1qphdsdz`): the header
 * first and whole, then the outline, then the windows in line order. Windows
 * that fit are returned whole; the first one that does not is cut TEXTUALLY on
 * a full line and marked `truncated`; every later window keeps its `range`,
 * loses its content and is marked `truncated` — no window disappears. The
 * `truncationHint` lists the windows whose content was not returned (the rest
 * of the cut window included) as ready arguments in the caller's channel.
 */
function degradeContentView(
  header: ArtifactReadHeader,
  outline: ArtifactOutlineEntry[],
  ranges: ContractWindow[],
  lines: string[],
  scope: ArtifactRange[] | undefined,
  ctx: ArtifactReadContext,
): ArtifactReadResult {
  const budget = artifactReadBudget(ctx);
  const size = (r: ArtifactRange): number => r.end - r.start + 1;
  /**
   * Windows before `cut` whole, window `cut` with its first `kept` lines — or,
   * when no full line is kept, with the first `chars` characters of its first
   * line (from the window's own `offset`) — the rest empty; `shown` is the
   * outline returned and `omitted` its first entry left out when the outline
   * itself was cut.
   */
  const build = (
    cut: number,
    kept: number,
    shown: ArtifactOutlineEntry[] = outline,
    omitted?: ArtifactOutlineEntry,
    chars = 0,
  ): ArtifactReadResult => {
    const windows: ArtifactReadWindow[] = [];
    const pending: ArtifactReadWindowArg[] = [];
    ranges.forEach((range, i) => {
      if (i < cut) {
        windows.push({ range, content: windowText(lines, range) });
      } else if (i === cut && kept === 0 && chars > 0) {
        // M36 `9ughe5kw`: a line longer than the budget is returned as a
        // character prefix, and the read goes on from the next character of
        // the SAME line with `offset`.
        const from = range.offset ?? 0;
        windows.push({ range, content: (lines[range.start - 1] ?? '').slice(from, from + chars), truncated: true });
        pending.push({ start: range.start, end: range.end, offset: from + chars });
      } else if (i === cut) {
        windows.push({ range, content: windowText(lines, range, kept), truncated: true });
        pending.push(
          kept === 0 && range.offset
            ? { start: range.start, end: range.end, offset: range.offset }
            : { start: range.start + kept, end: range.end },
        );
      } else {
        windows.push({ range, content: '', truncated: true });
        pending.push({ ...range });
      }
    });
    const outlineHint = omitted ? `; ${outlineReadOn(omitted, scope, lines.length, ctx)}` : '';
    return {
      header,
      outline: shown,
      windows,
      truncated: true,
      truncationHint: contentHint(packBySize(pending, header, lines, budget), ctx) + outlineHint,
    };
  };
  // The whole set of windows is over the budget (that is why we are here), so
  // some window is cut: find the first one that does not fit whole.
  if (ranges.length === 0) return { header, outline, windows: [], truncated: true, truncationHint: contentHint([], ctx) };
  // K19: the outline comes before the windows, but it is under the budget too.
  // When even the whole outline with every window emptied (each keeping its
  // range — no window disappears) is over the budget, the outline is cut to a
  // prefix of its tree and no window carries content.
  if (artifactResponseChars(build(0, 0)) > budget) {
    const withOutline = (keep: number): ArtifactReadResult => {
      const cutOutline = outlinePrefix(outline, keep);
      return build(0, 0, cutOutline.outline, cutOutline.omitted);
    };
    return withOutline(largestFitting(outlineCount(outline) - 1, (k) => artifactResponseChars(withOutline(k)) <= budget));
  }
  let cut = 0;
  while (cut < ranges.length - 1 && artifactResponseChars(build(cut + 1, 0)) <= budget) cut++;
  // The most full lines of the cut window that still fit; fewer lines never
  // cost more, so the search is monotone.
  let lo = 0;
  let hi = size(ranges[cut]!) - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (artifactResponseChars(build(cut, mid)) <= budget) lo = mid;
    else hi = mid - 1;
  }
  // M36 `wdrh3hm0`: the first window is cut on a full line or through
  // `offset`. When nothing at all was returned because the window's first line
  // alone is over the budget, a cut on a full line would return nothing and
  // the reading could never go on: the line comes back as a character prefix.
  if (cut === 0 && lo === 0) {
    const first = ranges[0]!;
    const rest = (lines[first.start - 1] ?? '').length - (first.offset ?? 0);
    const chars = largestFitting(rest - 1, (c) => artifactResponseChars(build(0, 0, outline, undefined, c)) <= budget);
    if (chars > 0) return build(0, 0, outline, undefined, chars);
  }
  return build(cut, lo);
}

/**
 * The windows whose content was not returned, packed by size into the next
 * calls (M36 `1qphdsdz`, K21), in line order, the way `get_run_overview` packs
 * its truncated instances: a window costs its serialized `{ range, content }`,
 * the room of a call is the budget less the header, so each call answers with
 * its packed windows whole when they fit. Every call takes at least one window
 * (it must progress) and at most `MAX_ANCHORS_PER_CALL`. Together the calls
 * cover every unreturned window, so following them reads the content to its
 * end.
 */
function packBySize(
  pending: ArtifactReadWindowArg[],
  header: ArtifactReadHeader,
  lines: string[],
  budget: number,
): ArtifactReadWindowArg[][] {
  const room = budget - artifactResponseChars({ header, windows: [], truncated: false });
  const calls: ArtifactReadWindowArg[][] = [];
  let packed: ArtifactReadWindowArg[] = [];
  let spent = 0;
  for (const w of pending) {
    const window: ArtifactReadWindow = { range: w, content: windowText(lines, w) };
    const cost = JSON.stringify(window).length + 1;
    if (packed.length > 0 && (packed.length === MAX_ANCHORS_PER_CALL || spent + cost > room)) {
      calls.push(packed);
      packed = [];
      spent = 0;
    }
    packed.push(w);
    spent += cost;
  }
  if (packed.length > 0) calls.push(packed);
  return calls;
}

/**
 * The hint of a cut content view: the windows whose content was not returned,
 * as the ready arguments of the calls they are `packed` into, in order.
 */
function contentHint(packed: ArtifactReadWindowArg[][], ctx: ArtifactReadContext): string {
  const cut = `${ctx.kind} '${ctx.path}' was cut by the response budget`;
  if (packed.length === 0) return `${cut} — read its sections by the outline's ranges`;
  const calls = packed.map((windows) => rangeListSpelling(ctx.channel, windows));
  return `${cut} — the outline maps it; read on with ${calls.join(', then with ')}`;
}

/**
 * The outline of an artifact (M36 `1qphdsdz`), computed by THE section parser
 * of M06 (`parseSections`, with `frontmatter: true` because the content is the
 * whole file) — not by a scanner of its own, so a `## …` line inside a code
 * block is not a heading, and not from `section_index`, which artifacts never
 * enter. Each entry's `range` is its subtree, `headingLine` … `subtreeEndLine`,
 * in the whole file's line numbers, so it is directly reusable as a window;
 * `chars` is the length of that range's text. `anchor` is present only when
 * the heading has one. Entries nest by the parser's `parent`.
 *
 * With `scope` (the merged windows of `range`, M36 `9ughe5kw`) only sections
 * whose HEADING line lies inside one of the windows are listed. The tree stays
 * consistent: an entry whose parent falls outside the scope becomes a root.
 */
export function artifactOutline(content: string, scope?: ArtifactRange[]): ArtifactOutlineEntry[] {
  const lines = content.split('\n');
  const parsed = parseSections(content, { frontmatter: true });
  const entries: ArtifactOutlineEntry[] = [];
  const roots: ArtifactOutlineEntry[] = [];
  for (const s of parsed.sections) {
    if (scope && !scope.some((w) => s.headingLine >= w.start && s.headingLine <= w.end)) continue;
    const range = { start: s.headingLine, end: s.subtreeEndLine };
    const entry: ArtifactOutlineEntry = {
      level: s.level,
      heading: s.heading,
      ...(s.anchor !== null ? { anchor: s.anchor } : {}),
      range,
      chars: lines.slice(range.start - 1, range.end).join('\n').length,
      children: [],
    };
    entries[s.position] = entry;
    const parent = s.parent !== null ? entries[s.parent] : undefined;
    if (parent) parent.children.push(entry);
    else roots.push(entry);
  }
  return roots;
}

/** The operation a pattern refusal names: the caller's `operation`, else the read of the kind, `get_<kind>`. */
function readOperationName(ctx: ArtifactReadContext): `get_${string}` {
  return ctx.operation ?? `get_${ctx.kind}`;
}

/** The core's refusals re-thrown as the family's `DomainError`, code, message and hint kept. */
function asFamilyError<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (isDiscoveryError(err)) throw new DomainError(err.code, err.message, err.hint);
    throw err;
  }
}

/**
 * The length ceiling of the hits view's pattern, checked here rather than by
 * the core's `assertPatternWithinLimit`: the refusal names the PARAMETER the
 * caller passed (`query` or `regex`) and its hint is a ready argument in the
 * caller's channel spelling (`n9qp5ja7`), like every other refusal of
 * `readArtifact`. It runs before any probe or compilation.
 */
function assertArtifactPatternWithinLimit(
  param: 'query' | 'regex',
  pattern: string,
  operation: `get_${string}`,
  ctx: ArtifactReadContext,
): void {
  if (pattern.length <= MAX_PATTERN_CHARS) return;
  const example = param === 'query' ? 'TODO' : '^(GET|POST) /v1/';
  const spelled =
    ctx.channel === 'rest'
      ? `?view=operation&${param}=${encodeURIComponent(example)}`
      : `${param}: ${JSON.stringify(example)}`;
  throw new DomainError(
    'INVALID_ARGUMENT',
    `${param} is ${pattern.length} characters; ${operation} accepts at most ${MAX_PATTERN_CHARS}`,
    `shorten the ${param} — a long alternation is almost always several narrower calls, e.g. ${spelled}`,
  );
}

/**
 * The pattern of the hits view, compiled in the LINE dialect of M39
 * (`dd1hre2r`, `natn4nos`) by the compiler `search_pages` uses — not a third
 * version of it. `query` is a case-insensitive substring; `regex` is matched
 * with the `i` flag. A pattern longer than `MAX_PATTERN_CHARS` and one that can
 * only match across a line boundary are `INVALID_ARGUMENT`: the artifact is
 * matched line by line, so such a pattern would silently find nothing.
 */
function artifactLocator(args: ArtifactReadArgs, ctx: ArtifactReadContext): LineLocator {
  const operation = readOperationName(ctx);
  const rest = ctx.channel === 'rest';
  const acrossHint = rest
    ? 'search for one line alone, then read the hit\'s section with ?view=operation&range=<section.range> to read across the boundary'
    : 'search for one line alone, then read the hit\'s section with range: section.range to read across the boundary';
  return asFamilyError(() => {
    if (args.regex !== undefined) {
      if (args.regex.length === 0) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `the read of ${ctx.kind} '${ctx.path}' got an empty regex`,
          rest ? 'pass ?view=operation&regex=pattern, or omit it to read the content' : 'pass regex: "pattern", or omit it to read the content',
        );
      }
      assertArtifactPatternWithinLimit('regex', args.regex, operation, ctx);
      return lineRegexLocator(args.regex, { operation, acrossHint });
    }
    const query = (args.query ?? '').trim();
    if (query.length === 0) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `the read of ${ctx.kind} '${ctx.path}' got an empty query`,
        rest ? 'pass ?view=operation&query=text, or omit it to read the content' : 'pass query: "text", or omit it to read the content',
      );
    }
    assertArtifactPatternWithinLimit('query', query, operation, ctx);
    if (query.includes('\n')) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `query contains a newline, which cannot match: ${operation} matches one LINE at a time`,
        acrossHint,
      );
    }
    return lineQueryLocator(query);
  });
}

/**
 * The hits view (M36 `1qphdsdz`): every line of the scope (the merged windows
 * of `range`, or the whole file) matched by the pattern, in line order, paged
 * by `limit`/`offset`. Each hit carries its 1-based line in the whole file,
 * the heading path and the `section` of the nearest outline section containing
 * the line (M39 `ssyq5zir`: a child's heading line belongs to the child).
 */
function artifactHits(
  content: string,
  lines: string[],
  header: ArtifactReadHeader,
  locate: LineLocator,
  scope: ArtifactRange[] | undefined,
  args: ArtifactReadArgs,
  ctx: ArtifactReadContext,
): ArtifactReadResult {
  const { limit, offset } = asFamilyError(() =>
    resolvePageRequest({ limit: args.limit, offset: args.offset }, MAX_LIMIT),
  );
  const parsed = parseSections(content, { frontmatter: true });
  const windows = scope ?? [{ start: 1, end: lines.length }];
  const all: ArtifactReadHit[] = [];
  for (const w of windows) {
    for (let line = w.start; line <= w.end; line++) {
      const text = lines[line - 1] ?? '';
      const m = locate(text);
      if (!m) continue;
      const from = Math.max(0, m.index - HUNK_WINDOW_CHARS);
      const to = Math.min(text.length, m.index + m.length + HUNK_WINDOW_CHARS);
      all.push({ line, ...hitSection(parsed, content, lines, line), fragment: text.slice(from, to) });
    }
  }
  const page = all.slice(offset, offset + limit);
  const budget = artifactReadBudget(ctx);
  const build = (kept: number): ArtifactReadResult => {
    const hits = page.slice(0, kept);
    const next = offset + hits.length;
    if (next >= all.length) return { header, hits, truncated: false };
    const cutByBudget = kept < page.length;
    return {
      header,
      hits,
      truncated: true,
      truncationHint:
        `${all.length - next} more hits after offset ${next} (${all.length} in total)` +
        (cutByBudget ? ', the list was cut by the response budget' : '') +
        ` — read on with ${hitsReadOnSpelling(ctx.channel, args, scope, next)}`,
    };
  };
  // M36 `wdrh3hm0`: the header comes first and whole; the hit list is cut from
  // its tail while the response is over the budget (K19). A hit is a few
  // hundred characters at most (`HUNK_WINDOW_CHARS` each side), so at least
  // one hit fits whenever the header leaves room for it and the next offset
  // moves forward; only a header filling the budget on its own leaves none.
  let kept = page.length;
  let out = build(kept);
  if (artifactResponseChars(out) <= budget) return out;
  let spent = artifactResponseChars(out);
  while (kept > 1 && spent > budget) {
    kept--;
    spent -= JSON.stringify(page[kept]).length + 1;
  }
  out = build(kept);
  // The estimate ignores the hint's own length change; settle it exactly.
  while (kept > 0 && artifactResponseChars(out) > budget) {
    kept--;
    out = build(kept);
  }
  return out;
}

/**
 * 2.2.10 (M36 `1qphdsdz`, K18) — the ready arguments of the next call of the
 * hits view, in the caller's channel spelling: the same pattern, the same
 * scope (the merged windows of `range`, which select the same lines), the same
 * `limit` when the caller passed one, and the next `offset` of the list.
 */
function hitsReadOnSpelling(
  channel: ArtifactReadChannel | undefined,
  args: ArtifactReadArgs,
  scope: ArtifactRange[] | undefined,
  nextOffset: number,
): string {
  const param: 'query' | 'regex' = args.regex !== undefined ? 'regex' : 'query';
  const pattern = (param === 'regex' ? args.regex : args.query) ?? '';
  if (channel === 'rest') {
    const parts = [`${param}=${encodeURIComponent(pattern)}`];
    if (scope) parts.push(rangeListSpelling('rest', scope).replace(/^\?view=operation&/, ''));
    if (args.limit !== undefined) parts.push(`limit=${args.limit}`);
    parts.push(`offset=${nextOffset}`);
    return `?view=operation&${parts.join('&')}`;
  }
  const parts = [`${param}: ${JSON.stringify(pattern)}`];
  if (scope) parts.push(rangeListSpelling('tool', scope));
  if (args.limit !== undefined) parts.push(`limit: ${args.limit}`);
  parts.push(`offset: ${nextOffset}`);
  return parts.join(', ');
}

/**
 * The section a hit lies in: the DEEPEST outline section whose subtree contains
 * the line, so the heading line of a child belongs to the child. Sections come
 * in document order, so the last one containing the line is the deepest. A line
 * outside every section — in the frontmatter or the preamble — gets that block's
 * own range, without an anchor and with an empty heading path.
 */
function hitSection(
  parsed: SectionParseResult,
  content: string,
  lines: string[],
  line: number,
): Pick<ArtifactReadHit, 'headingPath' | 'section'> {
  let found: SectionParseResult['sections'][number] | undefined;
  for (const s of parsed.sections) {
    if (s.headingLine > line) break;
    if (line <= s.subtreeEndLine) found = s;
  }
  if (found) {
    return {
      headingPath: [...headingPathOf(parsed, found), found.heading],
      section: {
        range: { start: found.headingLine, end: found.subtreeEndLine },
        ...(found.anchor !== null ? { anchor: found.anchor } : {}),
      },
    };
  }
  const fmLines = frontmatterLineCount(content);
  if (line <= fmLines) return { headingPath: [], section: { range: { start: 1, end: fmLines } } };
  const firstHeading = parsed.sections[0]?.headingLine ?? lines.length + 1;
  return { headingPath: [], section: { range: { start: fmLines + 1, end: firstHeading - 1 } } };
}

/**
 * The view is ONE (M36 `9ughe5kw`): content (default), outline (`stat: true`)
 * or hits (`query` or `regex`). `stat` together with a pattern is refused — the
 * message names both parameters — and so is `query` together with `regex`, as
 * in the search dialect of the core. Checked before any view is built.
 */
function assertSingleView(args: ArtifactReadArgs, ctx: ArtifactReadContext): void {
  const rest = ctx.channel === 'rest';
  if (args.query !== undefined && args.regex !== undefined) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `the read of ${ctx.kind} '${ctx.path}' takes either query or regex, not both`,
      rest
        ? 'pass ?query=text for a phrase or ?regex=pattern for a pattern'
        : 'pass query: "text" for a phrase or regex: "pattern" for a pattern',
    );
  }
  if (args.stat === true && (args.query !== undefined || args.regex !== undefined)) {
    const pattern = args.regex !== undefined ? 'regex' : 'query';
    throw new DomainError(
      'INVALID_ARGUMENT',
      `the read of ${ctx.kind} '${ctx.path}' takes stat or ${pattern}, not both: the view is one ` +
        `(stat gives the outline, ${pattern} gives the hits)`,
      rest
        ? `read the outline with ?view=operation&stat=true, or the hits with ?view=operation&${pattern}=… without stat`
        : `read the outline with stat: true, or the hits with ${pattern} without stat`,
    );
  }
}

/**
 * The version guard (M36 `7ssg1zgg`): a `hash` that differs from the sha256 of
 * the whole file is REFUSED with `CONTENT_CHANGED`, before any view is built —
 * never answered with a change flag. Line numbers taken from an outline go
 * stale when another thread edits the same artifact, and a window over other
 * content than the one planned is a silent mistake worse than a refusal. The
 * message carries the current hash; the hint sends the caller back to `stat`.
 */
function assertArtifactVersion(content: string, hash: string | undefined, ctx: ArtifactReadContext): void {
  if (hash === undefined) return;
  const current = hashContent(content);
  if (hash === current) return;
  throw new DomainError(
    'CONTENT_CHANGED',
    `${ctx.kind} '${ctx.path}' changed since it was read: hash ${hash} does not match the current hash ${current}`,
    `start again with ${ctx.channel === 'rest' ? '?view=operation&stat=true' : 'stat: true'} — the outline's line numbers are stale`,
  );
}

/**
 * Normalise the contract's `range` (M36 `9ughe5kw`): one window or a list of
 * 1…`MAX_ANCHORS_PER_CALL` windows, 1-based and inclusive over the whole file
 * with its frontmatter. A window starting past the end is refused with the
 * file's size; an end past the end is clamped to the last line. Windows come
 * back in line order, each with its own range; overlapping and adjacent
 * windows (`end + 1 === next.start`) are merged into one, so no line is
 * returned twice. A window's `offset` (a character position on its first
 * line, from a `truncationHint`) is kept when it is above 0 and the window is
 * not merged into an earlier one.
 */
function contractWindows(
  range: ArtifactReadWindowArg | ArtifactReadWindowArg[],
  ctx: ArtifactReadContext,
  lines: string[],
): ContractWindow[] {
  const list = Array.isArray(range) ? range : [range];
  if (list.length < 1) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `range for ${ctx.kind} '${ctx.path}' is an empty list; it takes 1 to ${MAX_ANCHORS_PER_CALL} windows`,
      `pass at least one window, e.g. ${rangeListSpelling(ctx.channel, [{ start: 1, end: Math.min(200, lines.length) }])}, or omit range to read the whole file`,
    );
  }
  if (list.length > MAX_ANCHORS_PER_CALL) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `range for ${ctx.kind} '${ctx.path}' has ${list.length} windows; it takes 1 to ${MAX_ANCHORS_PER_CALL}`,
      `pass at most ${MAX_ANCHORS_PER_CALL} windows per call — read the first ${MAX_ANCHORS_PER_CALL} with ` +
        `${rangeListSpelling(ctx.channel, list.slice(0, MAX_ANCHORS_PER_CALL))} and the rest in the next call`,
    );
  }
  const lineCount = lines.length;
  const windows: ContractWindow[] = [];
  for (const w of list) {
    const { start, end, offset } = w;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `invalid range { start: ${String(start)}, end: ${String(end)} } for ${ctx.kind} '${ctx.path}' ` +
          `(${lineCount} lines): start and end are integers with 1 <= start <= end`,
        `the window is 1-based and inclusive: ${rangeSpelling(ctx.channel, 1, Math.min(200, lineCount))}`,
      );
    }
    if (start > lineCount) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `range starts at line ${start} but ${ctx.kind} '${ctx.path}' has ${lineCount} lines`,
        `read the tail with ${rangeSpelling(ctx.channel, Math.max(lineCount - 199, 1), lineCount)}`,
      );
    }
    if (offset !== undefined) {
      // M36 `9ughe5kw`: the offset is a character position on the window's
      // FIRST line; one outside that line points at nothing.
      const lineChars = (lines[start - 1] ?? '').length;
      if (!Number.isInteger(offset) || offset < 0 || (offset > 0 && offset >= lineChars)) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `offset ${String(offset)} is outside line ${start} of ${ctx.kind} '${ctx.path}', which has ${lineChars} characters`,
          `take the offset only from a truncationHint; read the window from the line start with ` +
            `${rangeListSpelling(ctx.channel, [{ start, end, offset: 0 }])}`,
        );
      }
    }
    // Offset 0 is the line start: the window is a plain one.
    windows.push(
      offset !== undefined && offset > 0
        ? { start, end: Math.min(end, lineCount), offset }
        : { start, end: Math.min(end, lineCount) },
    );
  }
  windows.sort((a, b) => a.start - b.start || (a.offset ?? 0) - (b.offset ?? 0) || a.end - b.end);
  const merged: ContractWindow[] = [];
  for (const w of windows) {
    const last = merged[merged.length - 1];
    if (last && w.start <= last.end + 1) {
      // A window merged into an earlier one keeps the earlier start: when both
      // start on the same line, the sort put the smaller offset (or the line
      // start) first, so no character of that line is lost.
      last.end = Math.max(last.end, w.end);
    } else {
      merged.push({ ...w });
    }
  }
  return merged;
}

/** The budget a `readArtifact` call measures against (M36 `wdrh3hm0`). */
export function artifactReadBudget(ctx: ArtifactReadContext): number {
  return ctx.budgetChars ?? DEFAULT_BUDGET_CHARS;
}

/** A response's cost: characters of its serialized JSON, as the core budget counts (M39). */
export function artifactResponseChars(result: ArtifactReadResult): number {
  return JSON.stringify(result).length;
}

/**
 * How many lines the leading `---` block occupies, 0 when there is none.
 *
 * Deliberately literal: only a file whose very first line is exactly the fence
 * has frontmatter, which is the same rule `gray-matter` applies at position 0 —
 * the divergence this helper exists to avoid is at every OTHER position.
 */
function frontmatterLineCount(whole: string): number {
  const lines = whole.split('\n');
  if ((lines[0] ?? '').trim() !== '---') return 0;
  for (let i = 1; i < lines.length; i++) {
    if ((lines[i] ?? '').trim() === '---') return i + 1;
  }
  return 0;
}
