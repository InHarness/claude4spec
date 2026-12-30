/**
 * M39 `scvc574d` — the windowed text-read CORE: one contract for reading text
 * of any length by line windows and pattern hits, independent of markdown.
 *
 * The core does not know what a frontmatter, an outline or a section is: it
 * sees lines and characters (`dso9op7z`). Everything that follows from the
 * structure of one particular subject is the consumer's OVERLAY, handed in as
 * hooks: header fields, overlay items placed ahead of the windows, fields added
 * to a hit, the start of the default window, and the spelling of hints in the
 * consumer's channel. The consumer declares only its address (where the text
 * comes from), the refusals tied to that address, its header fields and its
 * overlay; everything else — range, views, budget, truncation — is this module.
 *
 * Why one contract: a long text is always read with the same sequence — size
 * first, then exactly the fragments needed — and a separate contract per
 * subject would teach the agent a separate sequence for each of them.
 *
 * Version guard (`s54pp947`): the core exposes NO guard of its own and owns no
 * `CONTENT_CHANGED` code. A consumer whose text may change between calls hands
 * in a `guard` (its hash function and its own refusal); only then does the
 * header carry `hash` and a passed `hash` get checked. A consumer whose text is
 * immutable hands in none, and its header has no `hash`.
 *
 * Errors: the core's refusals are `INVALID_ARGUMENT` of the discovery
 * catalogue (`DiscoveryError`); a consumer with its own error family re-frames
 * them, code, message and hint kept.
 */

import { DEFAULT_BUDGET_CHARS, HUNK_WINDOW_CHARS, MAX_ANCHORS_PER_CALL, MAX_PATTERN_CHARS } from './budget.js';
import { invalidArgument } from './errors.js';
import { MAX_LIMIT, resolvePageRequest } from './pagination.js';
import { lineQueryLocator, lineRegexLocator, type LineLocator } from './search/line-pattern.js';

/** A 1-based inclusive line range over the whole text. */
export interface TextRange {
  start: number;
  end: number;
}

/** One window of the contract: 1-based, inclusive, counted over the whole text. */
export interface TextWindowArg extends TextRange {
  /** Character position on the window's first line; taken only from a `truncationHint`. */
  offset?: number;
}

// ---------------------------------------------------------------------------
// Spelling of hints per channel
// ---------------------------------------------------------------------------

/** One parameter of a ready call: a window list, or a named scalar. */
export type SpelledParam = { range: TextWindowArg[] } | { name: string; value: string | number | boolean };

/**
 * How the consumer's channel writes the ready arguments of the next call. The
 * window is the same in every channel; its SPELLING is not — a hint in another
 * channel's spelling would propose a call this channel cannot make.
 */
export interface TextReadSpelling {
  call(params: SpelledParam[]): string;
}

function toolWindow(w: TextWindowArg): string {
  return w.offset !== undefined
    ? `{ start: ${w.start}, end: ${w.end}, offset: ${w.offset} }`
    : `{ start: ${w.start}, end: ${w.end} }`;
}

/** The tool channel: `range: { start, end }` / `range: [ … ]`, `name: value`, joined by commas. */
export const toolSpelling: TextReadSpelling = {
  call(params) {
    return params
      .map((p) => {
        if ('range' in p) {
          const parts = p.range.map(toolWindow);
          return p.range.length === 1 ? `range: ${parts[0]}` : `range: [${parts.join(', ')}]`;
        }
        return `${p.name}: ${typeof p.value === 'string' ? JSON.stringify(p.value) : String(p.value)}`;
      })
      .join(', ');
  },
};

/**
 * A query-string channel: `<base>&range=a-b,c:o-d&name=value`, an offset window
 * spelled `<start>:<offset>-<end>`. `base` is what precedes the parameters, e.g.
 * `?view=operation`; without a `?` in it the first parameter opens the query.
 */
export function querySpelling(base: string): TextReadSpelling {
  return {
    call(params) {
      const parts = params.map((p) => {
        if ('range' in p) {
          const ws = p.range.map((w) =>
            w.offset !== undefined ? `${w.start}:${w.offset}-${w.end}` : `${w.start}-${w.end}`,
          );
          return `range=${ws.join(',')}`;
        }
        return `${p.name}=${typeof p.value === 'string' ? encodeURIComponent(p.value) : String(p.value)}`;
      });
      if (parts.length === 0) return base;
      return `${base}${base.includes('?') ? '&' : '?'}${parts.join('&')}`;
    },
  };
}

// ---------------------------------------------------------------------------
// Input, output, hooks
// ---------------------------------------------------------------------------

/** The contract's input — every parameter optional (`9snoh9da`). */
export interface TextReadArgs {
  /** One window or a list of 1…`MAX_ANCHORS_PER_CALL` windows; absent = the default window. */
  range?: TextWindowArg | TextWindowArg[];
  /** Hits view — literal, case-insensitive substring. */
  query?: string;
  /** Hits view — regular expression of the line dialect. */
  regex?: string;
  /** Paging of the hit list. */
  limit?: number;
  offset?: number;
  /** Version guard; checked only when the consumer hands in a `guard`. */
  hash?: string;
}

/** The core's header fields; the consumer's fields come beside them. */
export interface TextReadCoreHeader {
  lines: number;
  chars: number;
  /** Present only for a consumer with a version guard. */
  hash?: string;
}

export interface TextReadWindow {
  /** The window as read; `offset` present when its content starts inside its first line. */
  range: TextWindowArg;
  content: string;
  truncated?: true;
}

/** One hit: the 1-based line, the consumer's fields, a fragment of `HUNK_WINDOW_CHARS` radius. */
export type TextReadHit<E extends object = Record<never, never>> = { line: number } & E & { fragment: string };

/** The contract's output (`qxgrhs8a`): `truncated` is always present. Overlay items sit beside `header`. */
export interface TextReadResult<H extends object = Record<never, never>, E extends object = Record<never, never>> {
  header: TextReadCoreHeader & H;
  windows?: TextReadWindow[];
  hits?: TextReadHit<E>[];
  truncated: boolean;
  truncationHint?: string;
  [overlayField: string]: unknown;
}

/**
 * Overlay items placed ahead of the windows of a CUT content view (budget
 * order: header, overlay items, windows). `prefix(total)` is the whole overlay;
 * a shorter prefix is used when even the overlay with every window emptied is
 * over the budget, and then carries the `readOn` sentence appended to the hint.
 */
export interface TextReadOverlayItems {
  /** The response field the items go under. */
  field: string;
  /** How many items the whole overlay holds. */
  total: number;
  prefix(keep: number): { value: unknown; readOn?: string };
}

/** The consumer's overlay hooks; each one optional. */
export interface TextReadOverlay<H extends object, E extends object> {
  /** The consumer's header fields; the core's `lines`, `chars` and `hash` win on a clash. */
  header?: H;
  /** First line of the default window (absent `range`); omitted = 1. Past the end = no window. */
  defaultWindowStart?: number;
  /** Overlay items attached to a cut content view; called only when the view is cut. */
  contentItems?(scope: TextRange[] | undefined): TextReadOverlayItems | undefined;
  /** Fields added to a hit on line `line` (placed between `line` and `fragment`). */
  enrichHit?(line: number): E;
  /** The part of a cut content view's hint after the dash, given the spelled read-on calls. */
  describeContentCut?(calls: string[]): string;
  /** The navigation proposed instead of a pattern that can only match across lines. */
  acrossHint?: string;
}

/** A version guard (`s54pp947`): the consumer's hash and its own `CONTENT_CHANGED` refusal. */
export interface TextVersionGuard {
  hashOf(text: string): string;
  changed(given: string, current: string): Error;
}

export interface TextReadContext<H extends object = Record<never, never>, E extends object = Record<never, never>> {
  /** The subject named in refusals and hints, e.g. `brief 'a.md'`. Never selects behaviour. */
  subject: string;
  /** The operation the caller called, named in pattern refusals. */
  operation: `get_${string}`;
  /** Omitted = `toolSpelling`. */
  spelling?: TextReadSpelling;
  /** Response budget in characters of serialized JSON; omitted = `DEFAULT_BUDGET_CHARS`. */
  budgetChars?: number;
  /** Present only for a consumer whose text may change between calls. */
  guard?: TextVersionGuard;
  overlay?: TextReadOverlay<H, E>;
}

// ---------------------------------------------------------------------------
// Budget helpers
// ---------------------------------------------------------------------------

/** The budget a read measures against. */
export function textReadBudget(ctx: Pick<TextReadContext, 'budgetChars'>): number {
  return ctx.budgetChars ?? DEFAULT_BUDGET_CHARS;
}

/** A response's cost: characters of its serialized JSON, as the core budget counts. */
export function textResponseChars(result: unknown): number {
  return JSON.stringify(result).length;
}

/**
 * The largest `k` in `0…max` for which `fits(k)` holds, `0` when none does.
 * Cost grows with `k`, so the search is a bisection; the numbers inside a hint
 * can shift the cost by a few characters, so the result is settled downwards.
 */
export function largestFitting(max: number, fits: (k: number) => boolean): number {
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

function spellingOf(ctx: Pick<TextReadContext, 'spelling'>): TextReadSpelling {
  return ctx.spelling ?? toolSpelling;
}

// ---------------------------------------------------------------------------
// Range
// ---------------------------------------------------------------------------

/**
 * Normalise `range`: one window or a list of 1…`MAX_ANCHORS_PER_CALL` windows,
 * 1-based and inclusive over the whole text. An invalid window, a start past
 * the end, an empty or oversized list and an `offset` outside the window's
 * first line are `INVALID_ARGUMENT`, the message giving the line count or the
 * limit. An end past the end is clamped. Windows come back in line order;
 * overlapping and adjacent ones are merged, so no line is returned twice. An
 * `offset` above 0 is kept when the window is not merged into an earlier one.
 */
export function normalizeTextRange(
  range: TextWindowArg | TextWindowArg[],
  lines: string[],
  ctx: Pick<TextReadContext, 'subject' | 'spelling'>,
): TextWindowArg[] {
  const spell = spellingOf(ctx);
  const list = Array.isArray(range) ? range : [range];
  const lineCount = lines.length;
  if (list.length < 1) {
    throw invalidArgument(
      `range for ${ctx.subject} is an empty list; it takes 1 to ${MAX_ANCHORS_PER_CALL} windows`,
      `pass at least one window, e.g. ${spell.call([{ range: [{ start: 1, end: Math.min(200, lineCount) }] }])}, or omit range for the default window`,
    );
  }
  if (list.length > MAX_ANCHORS_PER_CALL) {
    throw invalidArgument(
      `range for ${ctx.subject} has ${list.length} windows; it takes 1 to ${MAX_ANCHORS_PER_CALL}`,
      `pass at most ${MAX_ANCHORS_PER_CALL} windows per call — read the first ${MAX_ANCHORS_PER_CALL} with ` +
        `${spell.call([{ range: list.slice(0, MAX_ANCHORS_PER_CALL) }])} and the rest in the next call`,
    );
  }
  const windows: TextWindowArg[] = [];
  for (const w of list) {
    const { start, end, offset } = w;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
      throw invalidArgument(
        `invalid range { start: ${String(start)}, end: ${String(end)} } for ${ctx.subject} ` +
          `(${lineCount} lines): start and end are integers with 1 <= start <= end`,
        `the window is 1-based and inclusive: ${spell.call([{ range: [{ start: 1, end: Math.min(200, lineCount) }] }])}`,
      );
    }
    if (start > lineCount) {
      throw invalidArgument(
        `range starts at line ${start} but ${ctx.subject} has ${lineCount} lines`,
        `read the tail with ${spell.call([{ range: [{ start: Math.max(lineCount - 199, 1), end: lineCount }] }])}`,
      );
    }
    if (offset !== undefined) {
      const lineChars = (lines[start - 1] ?? '').length;
      if (!Number.isInteger(offset) || offset < 0 || (offset > 0 && offset >= lineChars)) {
        throw invalidArgument(
          `offset ${String(offset)} is outside line ${start} of ${ctx.subject}, which has ${lineChars} characters`,
          `take the offset only from a truncationHint; read the window from the line start with ` +
            `${spell.call([{ range: [{ start, end, offset: 0 }] }])}`,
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
  const merged: TextWindowArg[] = [];
  for (const w of windows) {
    const last = merged[merged.length - 1];
    if (last && w.start <= last.end + 1) {
      // The earlier start wins: on the same line the sort put the smaller
      // offset (or the line start) first, so no character is lost.
      last.end = Math.max(last.end, w.end);
    } else {
      merged.push({ ...w });
    }
  }
  return merged;
}

/** The text of the first `count` lines of window `w`, its first line from the window's `offset`. */
export function windowText(lines: string[], w: TextWindowArg, count: number = w.end - w.start + 1): string {
  const taken = lines.slice(w.start - 1, w.start - 1 + count);
  if (taken.length > 0 && w.offset) taken[0] = taken[0]!.slice(w.offset);
  return taken.join('\n');
}

// ---------------------------------------------------------------------------
// The read
// ---------------------------------------------------------------------------

/**
 * Read `text` under the contract: the version guard (when the consumer has
 * one) before anything else, then one view — content (default) or hits
 * (`query` | `regex`). `range` narrows every view.
 */
export function readText<H extends object = Record<never, never>, E extends object = Record<never, never>>(
  text: string,
  args: TextReadArgs,
  ctx: TextReadContext<H, E>,
): TextReadResult<H, E> {
  const spell = spellingOf(ctx);
  if (args.query !== undefined && args.regex !== undefined) {
    throw invalidArgument(
      `the read of ${ctx.subject} takes either query or regex, not both`,
      `pass ${spell.call([{ name: 'query', value: 'text' }])} for a phrase or ${spell.call([{ name: 'regex', value: 'pattern' }])} for a pattern`,
    );
  }
  const current = ctx.guard ? ctx.guard.hashOf(text) : undefined;
  if (ctx.guard && args.hash !== undefined && args.hash !== current) {
    throw ctx.guard.changed(args.hash, current!);
  }
  const lines = text.split('\n');
  const header = {
    ...(ctx.overlay?.header ?? {}),
    ...(current !== undefined ? { hash: current } : {}),
    lines: lines.length,
    chars: text.length,
  } as TextReadCoreHeader & H;

  if (args.query !== undefined || args.regex !== undefined) {
    // The pattern is checked before the range: a refused pattern is refused
    // whatever the scope it would have run over.
    const locate = textLocator(args, ctx);
    const scope = args.range !== undefined ? normalizeTextRange(args.range, lines, ctx) : undefined;
    return readHits(lines, header, locate, scope, args, ctx);
  }

  const scoped = args.range !== undefined;
  let ranges: TextWindowArg[];
  if (args.range !== undefined) {
    ranges = normalizeTextRange(args.range, lines, ctx);
  } else {
    const start = Math.max(1, ctx.overlay?.defaultWindowStart ?? 1);
    ranges = start > lines.length ? [] : [{ start, end: lines.length }];
  }
  const windows: TextReadWindow[] = ranges.map((range) => ({ range, content: windowText(lines, range) }));
  const whole: TextReadResult<H, E> = { header, windows, truncated: false };
  if (textResponseChars(whole) <= textReadBudget(ctx)) return whole;
  const items = ctx.overlay?.contentItems?.(scoped ? ranges : undefined);
  return degradeContent(header, items, ranges, lines, ctx);
}

/**
 * The degradation of the content view (`3qjavute`): header first and whole,
 * then the overlay items, then the windows in line order. Windows that fit are
 * whole; the first that does not is cut on a full line — or, when not even its
 * first line fits, through `offset` — and marked `truncated`; every later
 * window keeps its `range`, loses its content and is marked `truncated`. No
 * window disappears.
 */
function degradeContent<H extends object, E extends object>(
  header: TextReadCoreHeader & H,
  items: TextReadOverlayItems | undefined,
  ranges: TextWindowArg[],
  lines: string[],
  ctx: TextReadContext<H, E>,
): TextReadResult<H, E> {
  const budget = textReadBudget(ctx);
  const fullOverlay = items ? items.prefix(items.total) : undefined;
  const build = (
    cut: number,
    kept: number,
    overlay: { value: unknown; readOn?: string } | undefined = fullOverlay,
    chars = 0,
  ): TextReadResult<H, E> => {
    const windows: TextReadWindow[] = [];
    const pending: TextWindowArg[] = [];
    ranges.forEach((range, i) => {
      if (i < cut) {
        windows.push({ range, content: windowText(lines, range) });
      } else if (i === cut && kept === 0 && chars > 0) {
        // A line longer than the budget comes back as a character prefix; the
        // read goes on from the next character of the SAME line with `offset`.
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
    // Budget order (`3qjavute`): header, overlay items, windows.
    return {
      header,
      ...(items && overlay ? { [items.field]: overlay.value } : {}),
      windows,
      truncated: true,
      truncationHint:
        contentHint(packBySize(pending, header, lines, budget), ctx) + (overlay?.readOn ? `; ${overlay.readOn}` : ''),
    };
  };
  if (ranges.length === 0) return build(0, 0);
  if (textResponseChars(build(0, 0)) > budget) {
    // Even the overlay with every window emptied is over: cut the overlay to a
    // prefix (when there is one); no window carries content.
    if (!items) return build(0, 0);
    const withOverlay = (keep: number): TextReadResult<H, E> => build(0, 0, items.prefix(keep));
    return withOverlay(largestFitting(items.total - 1, (k) => textResponseChars(withOverlay(k)) <= budget));
  }
  let cut = 0;
  while (cut < ranges.length - 1 && textResponseChars(build(cut + 1, 0)) <= budget) cut++;
  const first = ranges[cut]!;
  const lo = largestFitting(first.end - first.start, (k) => textResponseChars(build(cut, k)) <= budget);
  if (cut === 0 && lo === 0) {
    const head = ranges[0]!;
    const rest = (lines[head.start - 1] ?? '').length - (head.offset ?? 0);
    const chars = largestFitting(rest - 1, (c) => textResponseChars(build(0, 0, fullOverlay, c)) <= budget);
    if (chars > 0) return build(0, 0, fullOverlay, chars);
  }
  return build(cut, lo);
}

/**
 * The windows whose content was not returned, packed by size into the next
 * calls, in line order: a window costs its serialized `{ range, content }`, the
 * room of a call is the budget less the header. Every call takes at least one
 * window and at most `MAX_ANCHORS_PER_CALL`; together they cover every
 * unreturned window, so following them reads the text to its end.
 */
function packBySize(
  pending: TextWindowArg[],
  header: TextReadCoreHeader,
  lines: string[],
  budget: number,
): TextWindowArg[][] {
  const room = budget - textResponseChars({ header, windows: [], truncated: false });
  const calls: TextWindowArg[][] = [];
  let packed: TextWindowArg[] = [];
  let spent = 0;
  for (const w of pending) {
    const cost = textResponseChars({ range: w, content: windowText(lines, w) }) + 1;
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

function contentHint(packed: TextWindowArg[][], ctx: TextReadContext<object, object>): string {
  const spell = spellingOf(ctx);
  const calls = packed.map((windows) => spell.call([{ range: windows }]));
  const tail = ctx.overlay?.describeContentCut
    ? ctx.overlay.describeContentCut(calls)
    : calls.length === 0
      ? 'no window of this scope has content left to read'
      : `read on with ${calls.join(', then with ')}`;
  return `${ctx.subject} was cut by the response budget — ${tail}`;
}

// ---------------------------------------------------------------------------
// Hits
// ---------------------------------------------------------------------------

function assertTextPatternWithinLimit(
  param: 'query' | 'regex',
  pattern: string,
  ctx: TextReadContext<object, object>,
): void {
  if (pattern.length <= MAX_PATTERN_CHARS) return;
  const example = param === 'query' ? 'TODO' : '^(GET|POST) /v1/';
  throw invalidArgument(
    `${param} is ${pattern.length} characters; ${ctx.operation} accepts at most ${MAX_PATTERN_CHARS}`,
    `shorten the ${param} — a long alternation is almost always several narrower calls, e.g. ${spellingOf(ctx).call([{ name: param, value: example }])}`,
  );
}

/**
 * The pattern of the hits view, in the LINE dialect of M39 (`dd1hre2r`):
 * `query` a case-insensitive substring, `regex` matched with the `i` flag. An
 * empty pattern, one past `MAX_PATTERN_CHARS` and one that can only match
 * across a line boundary are `INVALID_ARGUMENT`.
 */
function textLocator(args: TextReadArgs, ctx: TextReadContext<object, object>): LineLocator {
  const spell = spellingOf(ctx);
  const acrossHint =
    ctx.overlay?.acrossHint ??
    `search for one line alone, then read a window around the hit's line, e.g. ${spell.call([{ range: [{ start: 1, end: 40 }] }])}, to read across the boundary`;
  if (args.regex !== undefined) {
    if (args.regex.length === 0) {
      throw invalidArgument(
        `the read of ${ctx.subject} got an empty regex`,
        `pass ${spell.call([{ name: 'regex', value: 'pattern' }])}, or omit it to read the content`,
      );
    }
    assertTextPatternWithinLimit('regex', args.regex, ctx);
    return lineRegexLocator(args.regex, { operation: ctx.operation, acrossHint });
  }
  const query = (args.query ?? '').trim();
  if (query.length === 0) {
    throw invalidArgument(
      `the read of ${ctx.subject} got an empty query`,
      `pass ${spell.call([{ name: 'query', value: 'text' }])}, or omit it to read the content`,
    );
  }
  assertTextPatternWithinLimit('query', query, ctx);
  if (query.includes('\n')) {
    throw invalidArgument(
      `query contains a newline, which cannot match: ${ctx.operation} matches one LINE at a time`,
      acrossHint,
    );
  }
  return lineQueryLocator(query);
}

/**
 * The hits view: every line of the scope matched by the pattern, in line
 * order, paged by `limit`/`offset`. Hits that do not fit the budget are not
 * returned here; `truncationHint` carries the `offset` the list resumes from.
 */
function readHits<H extends object, E extends object>(
  lines: string[],
  header: TextReadCoreHeader & H,
  locate: LineLocator,
  scope: TextWindowArg[] | undefined,
  args: TextReadArgs,
  ctx: TextReadContext<H, E>,
): TextReadResult<H, E> {
  const { limit, offset } = resolvePageRequest({ limit: args.limit, offset: args.offset }, MAX_LIMIT);
  const enrich = ctx.overlay?.enrichHit;
  const windows = scope ?? [{ start: 1, end: lines.length }];
  const all: TextReadHit<E>[] = [];
  for (const w of windows) {
    for (let line = w.start; line <= w.end; line++) {
      const text = lines[line - 1] ?? '';
      const m = locate(text);
      if (!m) continue;
      const from = Math.max(0, m.index - HUNK_WINDOW_CHARS);
      const to = Math.min(text.length, m.index + m.length + HUNK_WINDOW_CHARS);
      all.push({ line, ...(enrich ? enrich(line) : ({} as E)), fragment: text.slice(from, to) } as TextReadHit<E>);
    }
  }
  const page = all.slice(offset, offset + limit);
  const budget = textReadBudget(ctx);
  const spell = spellingOf(ctx);
  const param: 'query' | 'regex' = args.regex !== undefined ? 'regex' : 'query';
  const pattern = (param === 'regex' ? args.regex : args.query) ?? '';
  const build = (kept: number): TextReadResult<H, E> => {
    const hits = page.slice(0, kept);
    const next = offset + hits.length;
    if (next >= all.length) return { header, hits, truncated: false };
    const cutByBudget = kept < page.length;
    const params: SpelledParam[] = [{ name: param, value: pattern }];
    if (scope) params.push({ range: scope });
    if (args.limit !== undefined) params.push({ name: 'limit', value: args.limit });
    params.push({ name: 'offset', value: next });
    return {
      header,
      hits,
      truncated: true,
      truncationHint:
        `${all.length - next} more hits after offset ${next} (${all.length} in total)` +
        (cutByBudget ? ', the list was cut by the response budget' : '') +
        ` — read on with ${spell.call(params)}`,
    };
  };
  let kept = page.length;
  let out = build(kept);
  if (textResponseChars(out) <= budget) return out;
  let spent = textResponseChars(out);
  while (kept > 1 && spent > budget) {
    kept--;
    spent -= textResponseChars(page[kept]) + 1;
  }
  out = build(kept);
  // The estimate ignores the hint's own length change; settle it exactly.
  while (kept > 0 && textResponseChars(out) > budget) {
    kept--;
    out = build(kept);
  }
  return out;
}
