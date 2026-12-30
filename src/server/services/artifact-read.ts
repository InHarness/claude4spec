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
 *
 * 2.2.47 (M36 `0htz88vj`, coupling M36 → M39) — the read contract is the
 * windowed text-read CORE of M39 (`../discovery/text-read.ts`, `scvc574d`)
 * plus the artifact OVERLAY kept here: `path` and `frontmatter` in the header,
 * the default window after the frontmatter, the outline view (`stat: true`,
 * refused together with a pattern), `headingPath` and `section` in hits, the
 * outline attached to a cut content view ahead of the windows, and the version
 * guard with the family's `CONTENT_CHANGED`. Range, views, budget order and
 * truncation are the core's; this module does not repeat them.
 */

import matter from 'gray-matter';
import { DEFAULT_BUDGET_CHARS, MAX_ANCHORS_PER_CALL, truncateText } from '../discovery/budget.js';
import { isDiscoveryError } from '../discovery/errors.js';
import {
  largestFitting,
  normalizeTextRange,
  querySpelling,
  readText,
  textReadBudget,
  textResponseChars,
  toolSpelling,
  windowText,
  type TextRange,
  type TextReadOverlayItems,
  type TextReadSpelling,
  type TextVersionGuard,
  type TextWindowArg,
} from '../discovery/text-read.js';
import { hashContent } from './artifact-content.js';
import { ARTIFACT_READ_FAMILY, type ArtifactKind, type ArtifactReadFamily } from './chat-artifacts.js';
import { DomainError } from './tags.js';
import { headingPathOf, parseSections, type SectionParseResult } from '../../shared/section-parser.js';

/** A 1-based inclusive line window, 1-based and inclusive at both ends. */
export type ArtifactRange = TextRange;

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

/**
 * The core's spelling of the caller's channel: tool `range: { start, end }`,
 * rest `?view=operation&range=a-b,c:o-d`. A hint is a ready argument, so it
 * must be one the caller's channel can send back unchanged.
 */
function artifactSpelling(channel: ArtifactReadChannel | undefined): TextReadSpelling {
  return channel === 'rest' ? querySpelling('?view=operation') : toolSpelling;
}

/** The artifact as the core names it in refusals and hints. */
function artifactSubject(ctx: ArtifactReadContext): string {
  return `${ctx.kind} '${ctx.path}'`;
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
 * current hash. It is a family code, not a kind's — and not the core's: the
 * M39 core owns no guard code, the guarded consumer declares it (`s54pp947`).
 */
export const ARTIFACT_FAMILY_ERROR_CODES = ['IMMUTABLE_FIELD', 'INVALID_ARGUMENT', 'CONTENT_CHANGED'] as const;

/** The core's refusals re-thrown as the family's `DomainError`, code, message and hint kept. */
function asFamilyError<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (isDiscoveryError(err)) throw new DomainError(err.code, err.message, err.hint);
    throw err;
  }
}

/** `range` normalised by the core (M39 `9snoh9da`), its refusals as family errors. */
function artifactWindows(
  range: ArtifactReadWindowArg | ArtifactReadWindowArg[],
  lines: string[],
  ctx: ArtifactReadContext,
): ArtifactReadWindowArg[] {
  return asFamilyError(() =>
    normalizeTextRange(range, lines, { subject: artifactSubject(ctx), spelling: artifactSpelling(ctx.channel) }),
  );
}

/**
 * Apply a line window to an artifact's raw content — a thin delegation to the
 * core's range normalisation (M39 `9snoh9da`).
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
  const lines = content.split('\n');
  const [window] = artifactWindows({ start: range.start, end: range.end }, lines, ctx);
  return windowText(lines, window!);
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
    `${artifactSubject(ctx)} was truncated by the response budget — read it in windows with ` +
      `${artifactSpelling(ctx.channel).call([{ range: [{ start: 1, end: 400 }] }])} and advance (the file has ${lineCount} lines).`,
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
 * guard, one for every kind and every channel. Since 2.2.47 it is the M39
 * windowed text-read core plus the artifact overlay below.
 */

/** One window of the contract: 1-based, inclusive, counted over the whole file; `offset` from a hint only. */
export type ArtifactReadWindowArg = TextWindowArg;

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

/** The overlay's header fields; `hash` sits here only to keep its place in the header. */
type ArtifactHeaderFields = Pick<ArtifactReadHeader, 'path' | 'hash' | 'frontmatter'>;
/** The overlay's fields of a hit. */
type ArtifactHitFields = Pick<ArtifactReadHit, 'headingPath' | 'section'>;

function readHeader(content: string, hash: string, ctx: ArtifactReadContext): ArtifactReadHeader {
  return {
    path: ctx.path,
    hash,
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
 *
 * The content and hits views are the M39 core (`readText`) with the artifact
 * overlay; the outline view (`stat: true`) is the overlay's own third view.
 */
export function readArtifact(content: string, args: ArtifactReadArgs, ctx: ArtifactReadContext): ArtifactReadResult {
  assertSingleView(args, ctx);
  const hash = hashContent(content);
  const guard = artifactVersionGuard(content, hash, ctx);
  // M36 `7ssg1zgg`: the guard comes before any view is built, the outline view
  // included — and before the frontmatter is parsed.
  if (args.hash !== undefined && args.hash !== hash) throw guard.changed(args.hash, hash);
  const lines = content.split('\n');
  if (args.stat && args.query === undefined && args.regex === undefined) {
    const header = readHeader(content, hash, ctx);
    // M36 `9ughe5kw`: `range` is a scope, not only a content window — it
    // narrows every view, the outline included, so an outline larger than the
    // budget can be read on without a second parameter.
    const scope = args.range !== undefined ? artifactWindows(args.range, lines, ctx) : undefined;
    // M36 `1qphdsdz`: the outline view is the header plus `outline[]`, and no
    // windows — `stat` asks for the map, not the content.
    return degradeOutlineView(header, artifactOutline(content, scope), scope, lines.length, ctx);
  }
  let parsed: SectionParseResult | undefined;
  const sections = (): SectionParseResult => (parsed ??= parseSections(content, { frontmatter: true }));
  const frontmatter = { ...(matter(content).data as Record<string, unknown>) };
  const rest = ctx.channel === 'rest';
  const result = asFamilyError(() =>
    readText<ArtifactHeaderFields, ArtifactHitFields>(
      content,
      {
        range: args.range,
        query: args.query,
        regex: args.regex,
        limit: args.limit,
        offset: args.offset,
        hash: args.hash,
      },
      {
        subject: artifactSubject(ctx),
        operation: readOperationName(ctx),
        spelling: artifactSpelling(ctx.channel),
        budgetChars: artifactReadBudget(ctx),
        guard,
        overlay: {
          header: { path: ctx.path, hash, frontmatter },
          defaultWindowStart: frontmatterLineCount(content) + 1,
          // M36 `1qphdsdz`, `wdrh3hm0`: no outline while the read fits; over
          // the budget the outline follows the scope and is cut ahead of the
          // windows (header → outline → windows).
          contentItems: (scope) => outlineItems(content, scope, lines.length, ctx),
          enrichHit: (line) => hitSection(sections(), content, lines, line),
          describeContentCut: (calls) =>
            calls.length === 0
              ? "read its sections by the outline's ranges"
              : `the outline maps it; read on with ${calls.join(', then with ')}`,
          acrossHint: rest
            ? "search for one line alone, then read the hit's section with ?view=operation&range=<section.range> to read across the boundary"
            : "search for one line alone, then read the hit's section with range: section.range to read across the boundary",
        },
      },
    ),
  );
  return result as unknown as ArtifactReadResult;
}

/**
 * The outline as the core's overlay items of a cut content view: the whole
 * outline, or — when even the outline with every window emptied is over the
 * budget — a prefix of its tree with the `stat` read-on from the first omitted
 * heading (M36 `wdrh3hm0`).
 */
function outlineItems(
  content: string,
  scope: ArtifactRange[] | undefined,
  lineCount: number,
  ctx: ArtifactReadContext,
): TextReadOverlayItems {
  const outline = artifactOutline(content, scope);
  const total = outlineCount(outline);
  return {
    field: 'outline',
    total,
    prefix(keep) {
      if (keep >= total) return { value: outline };
      const cut = outlinePrefix(outline, keep);
      return cut.omitted
        ? { value: cut.outline, readOn: outlineReadOn(cut.omitted, scope, lineCount, ctx) }
        : { value: cut.outline };
    },
  };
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
  const spelled = artifactSpelling(ctx.channel).call([{ name: 'stat', value: true }, { range: first }]);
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
      truncationHint: `${artifactSubject(ctx)} was cut by the response budget — ${outlineReadOn(cut.omitted!, scope, lineCount, ctx)}`,
    };
  };
  return build(largestFitting(outlineCount(outline) - 1, (k) => artifactResponseChars(build(k)) <= budget));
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

/**
 * The section a hit lies in: the DEEPEST outline section whose subtree contains
 * the line, so the heading line of a child belongs to the child (M39
 * `ssyq5zir`). Sections come in document order, so the last one containing the
 * line is the deepest. A line outside every section — in the frontmatter or the
 * preamble — gets that block's own range, without an anchor and with an empty
 * heading path.
 */
function hitSection(
  parsed: SectionParseResult,
  content: string,
  lines: string[],
  line: number,
): ArtifactHitFields {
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
 * The version guard the artifact hands the core (M36 `7ssg1zgg`, M39
 * `s54pp947`): a `hash` that differs from the sha256 of the whole file is
 * REFUSED with the family's `CONTENT_CHANGED`, before any view is built —
 * never answered with a change flag. Line numbers taken from an outline go
 * stale when another thread edits the same artifact, and a window over other
 * content than the one planned is a silent mistake worse than a refusal. The
 * message carries the current hash; the hint sends the caller back to `stat`.
 * `hash` is the already computed hash of `content`, so the core does not hash
 * the file a second time.
 */
function artifactVersionGuard(content: string, hash: string, ctx: ArtifactReadContext): TextVersionGuard {
  return {
    hashOf: (text) => (text === content ? hash : hashContent(text)),
    changed: (given, current) =>
      new DomainError(
        'CONTENT_CHANGED',
        `${ctx.kind} '${ctx.path}' changed since it was read: hash ${given} does not match the current hash ${current}`,
        `start again with ${ctx.channel === 'rest' ? '?view=operation&stat=true' : 'stat: true'} — the outline's line numbers are stale`,
      ),
  };
}

/** The budget a `readArtifact` call measures against (M36 `wdrh3hm0`). */
export function artifactReadBudget(ctx: ArtifactReadContext): number {
  return textReadBudget(ctx);
}

/** A response's cost: characters of its serialized JSON, as the core budget counts (M39). */
export function artifactResponseChars(result: ArtifactReadResult): number {
  return textResponseChars(result);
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
