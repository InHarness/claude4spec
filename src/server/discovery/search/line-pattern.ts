/**
 * M39 `dd1hre2r` / `natn4nos` — the LINE dialect of a search pattern, compiled
 * in one place.
 *
 * Two operations match one line at a time: `search_pages` over the pages of a
 * root, and the hits view of the artifact read contract (M36 `1qphdsdz`), whose
 * pattern semantics are a quotation of this dialect. A second copy of the
 * compiler would be a third dialect waiting to drift, so both import this one:
 *
 *   - `regex` is a JavaScript regular expression body, matched with the `i`
 *     flag;
 *   - its LENGTH is checked first (`MAX_PATTERN_CHARS`), before any probe or
 *     compilation, because compiling a huge pattern is itself the cost the
 *     ceiling refuses;
 *   - a pattern that can only match across a line boundary (`\n`, `[\s\S]`, an
 *     inline flag group) is `INVALID_ARGUMENT`, never zero hits — a silent false
 *     negative reads as "it is not there".
 *
 * `search_entities` deliberately does NOT use this module: its unit of matching
 * is a whole field value, where crossing a line is the point.
 */

import { invalidArgument } from '../errors.js';
import { assertPatternWithinLimit, type PatternOperation } from './guards.js';

/** Where a pattern matched on one line: character position and length. */
export interface LineMatch {
  index: number;
  length: number;
}

/** Locates the first match of a compiled pattern on one line, or `null`. */
export type LineLocator = (line: string) => LineMatch | null;

export interface LinePatternOptions {
  /** The operation the refusal names. */
  operation: PatternOperation;
  /** The navigation a line-crossing refusal proposes instead (operation-specific). */
  acrossHint: string;
}

/**
 * Compile a `regex` of the line dialect. Throws `INVALID_ARGUMENT` for a pattern
 * past `MAX_PATTERN_CHARS`, one that can only match across a line boundary, and
 * one that does not compile. Case-insensitive.
 */
export function compileLineRegex(pattern: string, opts: LinePatternOptions): RegExp {
  // LENGTH first, and before the probes below: running three backtracking
  // probes over a 200 kB pattern is itself the cost the ceiling exists to
  // refuse, and so is compiling it.
  assertPatternWithinLimit(pattern, opts.operation);
  assertMatchableWithinOneLine(pattern, opts);
  try {
    return new RegExp(pattern, 'i');
  } catch (err) {
    throw invalidArgument(
      `invalid regex: ${(err as Error).message}`,
      'pass a JavaScript regular expression body without delimiters, e.g. "^## M\\\\d+"',
    );
  }
}

/** A `regex` of the line dialect as a locator: the first match on the line. */
export function lineRegexLocator(pattern: string, opts: LinePatternOptions): LineLocator {
  const re = compileLineRegex(pattern, opts);
  return (line) => {
    const m = re.exec(line);
    return m ? { index: m.index, length: m[0].length } : null;
  };
}

/**
 * A `query` of the line dialect as a locator: a case-insensitive SUBSTRING,
 * also inside a word — the UI's "search" field. The caller trims and checks
 * emptiness; the query is matched literally, so it needs no compilation.
 */
export function lineQueryLocator(query: string): LineLocator {
  const lower = query.toLowerCase();
  return (line) => {
    const index = line.toLowerCase().indexOf(lower);
    return index < 0 ? null : { index, length: query.length };
  };
}

/** Constructs that can only ever match ACROSS a line boundary — see below. */
const LINE_CROSSING: ReadonlyArray<{ probe: RegExp; what: string }> = [
  { probe: /\\n/, what: 'a newline escape' },
  { probe: /\[\\s\\S\]|\[\\S\\s\]/, what: 'the [\\s\\S] any-character idiom' },
  // Matches `(?i)`, `(?s:...)`, `(?-m:...)`; deliberately NOT `(?:`, `(?=`,
  // `(?!`, `(?<name>`, none of which reach the flag letter before the `)`/`:`.
  { probe: /\(\?[a-zA-Z-]*[imsxu][a-zA-Z-]*[):]/, what: 'an inline flag group' },
];

/**
 * Refuse a pattern that cannot match anything, rather than returning nothing.
 *
 * THE ASYMMETRY WITH `search_entities`, which accepts exactly these patterns:
 * there the unit of matching is the whole value of a field, and a field value
 * crossing a line is ordinary, so `[\s\S]` is a legitimate request rather than
 * an impossible one. Nothing here is shared with that operation — see the header
 * of `./entity-search.ts`, which states the same boundary from its side.
 *
 * A line-dialect operation matches LINE BY LINE, so a pattern spanning a line
 * boundary is not a narrow search — it is a search that cannot succeed.
 * Answering it with zero hits is a false negative dressed as a fact: the caller
 * concludes the term does not appear, which is the most expensive wrong answer
 * a search can give, because nothing downstream will contradict it. A silent
 * false negative is worse than an error, so it is made one.
 */
export function assertMatchableWithinOneLine(pattern: string, opts: LinePatternOptions): void {
  if (pattern.includes('\n')) {
    throw invalidArgument(
      `regex contains a literal newline, which cannot match: ${opts.operation} matches one LINE at a time`,
      opts.acrossHint,
    );
  }
  const probeSource = neutralise(pattern);
  for (const { probe, what } of LINE_CROSSING) {
    if (!probe.test(probeSource)) continue;
    throw invalidArgument(
      `regex contains ${what}, which cannot match: ${opts.operation} matches one LINE at a time, so a pattern spanning a line boundary silently finds nothing`,
      opts.acrossHint,
    );
  }
}

/**
 * Strip the two constructs that make a `\n` in the source harmless, so the
 * probes above only fire on a pattern that really reaches for a line boundary.
 *
 * A NEGATED class is the reason this exists: `[^\n]` is the standard idiom for
 * "anything WITHIN this line", so refusing `^[^\n]*TODO` rejects the most
 * line-oriented pattern there is — a guard against false negatives producing a
 * false refusal instead. An ESCAPED BACKSLASH is the other: in `\\n` the `n` is
 * a literal letter, and the pattern is searching prose for a backslash-n
 * sequence, which appears on one line like any other text.
 */
function neutralise(pattern: string): string {
  return pattern.replace(/\\\\/g, '').replace(/\[\^(?:\\.|[^\]\\])*\]/g, '');
}
