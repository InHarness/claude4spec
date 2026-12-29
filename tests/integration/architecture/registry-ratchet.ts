/**
 * Shared scanner of the "everything from the registry" ratchet (rung 0).
 *
 * The ratchet tests count the places where the host branches on a NAME (a
 * project-type slug, a subject id, a switch name, a skill source name, a
 * context type, an MCP server name or a skill REST route) instead of reading
 * the registry. This module holds the part every such test shares:
 *
 * - the production corpus (`productionFiles`),
 * - a literal-aware comment stripper that keeps line numbering
 *   (`stripComments`, criterion 2),
 * - matchers working on comment-free text: comparisons and calls
 *   (`matchComparisons`), quoted literals (`matchQuotedLiterals`), closed
 *   unions / arrays of literals (`matchLiteralUnions`), MCP server name
 *   segments (`matchServerNames`) and the first segment of a route
 *   (`matchRouteSegments`),
 * - aggregation of hits into `(file, literal) → count + lines`,
 * - the ledger format (`RatchetEntry`, `RatchetKind`, criterion 6) and the
 *   ratchet assertion `assertRatchet` (criteria 7–9),
 * - the existence check of explicitly listed file sets (`assertFilesExist`).
 *
 * Every matcher takes the source as a string, so the scanner itself is tested
 * on in-memory examples (`registry-ratchet.test.ts`). No tests live here.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

// ---------------------------------------------------------------------------
// Corpus
// ---------------------------------------------------------------------------

/** Directories under `src/` that hold data, not code. */
const EXCLUDED_DIRS = new Set(['__fixtures__', '__snapshots__']);

/**
 * Every production `.ts`/`.tsx` under `src/`, as a repo-relative POSIX path
 * (`src/...`), sorted. Test files (`*.test.ts(x)`) and the `__fixtures__` and
 * `__snapshots__` directories are excluded. `plugins/` lies outside `src/` and
 * is never walked: envelopes own their names.
 */
export function productionFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        walk(abs);
      } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        out.push(relative(REPO_ROOT, abs).split(sep).join('/'));
      }
    }
  };
  walk(join(REPO_ROOT, 'src'));
  return out.sort();
}

/** Reads a repo-relative file. */
export function readRepoFile(file: string): string {
  return readFileSync(join(REPO_ROOT, file), 'utf-8');
}

// ---------------------------------------------------------------------------
// Lexing: comment stripping and string literals
// ---------------------------------------------------------------------------

/** A static piece of a string literal, with its offset in the source. */
export interface LiteralChunk {
  text: string;
  offset: number;
}

/** One string literal of the source: `'…'`, `"…"` or a template `` `…` ``. */
export interface LiteralToken {
  quote: "'" | '"' | '`';
  /** Index of the opening quote. */
  start: number;
  /** Index just after the closing quote. */
  end: number;
  /**
   * Static text, as written (escapes are not decoded). One chunk for `'…'` and
   * `"…"`; a template is split at every `${…}`.
   */
  chunks: LiteralChunk[];
  /** The whole content when the literal has no interpolation, otherwise null. */
  value: string | null;
}

interface Lexed {
  /** The source with every comment character blanked (newlines kept). */
  code: string;
  /** String literals in source order (nested template literals included). */
  literals: LiteralToken[];
}

const REGEX_PREFIX_CHARS = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', ';', '+', '-', '*', '%', '~', '^']);
const REGEX_PREFIX_WORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'void', 'delete', 'throw', 'new', 'instanceof']);

const isIdentChar = (c: string): boolean => /[\w$]/.test(c);

/**
 * A small state machine, not a TS parser. States: code, line comment, block
 * comment, `'…'`, `"…"`, template (with `${…}` nesting) and regex literal.
 * A `'…'`/`"…"` that reaches a newline is closed there, so a stray apostrophe
 * (JSX text) damages one line at most.
 */
function lex(source: string): Lexed {
  const n = source.length;
  const out = source.split('');
  const literals: LiteralToken[] = [];
  const stack: Array<{ token: LiteralToken; braceDepth: number }> = [];
  let prevSig = '';
  let prevWord = '';

  const blank = (from: number, to: number): void => {
    for (let k = from; k < to; k++) {
      const c = out[k];
      if (c !== '\n' && c !== '\r') out[k] = ' ';
    }
  };

  const scanTemplateBody = (token: LiteralToken, from: number): number => {
    let j = from;
    while (j < n) {
      const c = source.charAt(j);
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === '`') {
        token.chunks.push({ text: source.slice(from, j), offset: from });
        token.end = j + 1;
        if (token.value === '') token.value = token.chunks.length === 1 ? source.slice(from, j) : null;
        return j + 1;
      }
      if (c === '$' && source.charAt(j + 1) === '{') {
        token.chunks.push({ text: source.slice(from, j), offset: from });
        token.value = null;
        stack.push({ token, braceDepth: 0 });
        return j + 2;
      }
      j++;
    }
    token.chunks.push({ text: source.slice(from), offset: from });
    token.end = n;
    if (token.value === '') token.value = token.chunks.length === 1 ? source.slice(from) : null;
    return n;
  };

  let i = 0;
  while (i < n) {
    const c = source.charAt(i);
    const d = source.charAt(i + 1);

    if (c === '/' && d === '/') {
      let j = i;
      while (j < n && source.charAt(j) !== '\n') j++;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === '/' && d === '*') {
      const close = source.indexOf('*/', i + 2);
      const j = close === -1 ? n : close + 2;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n) {
        const ch = source.charAt(j);
        if (ch === '\\') {
          j += 2;
          continue;
        }
        if (ch === c || ch === '\n') break;
        j++;
      }
      const closed = j < n && source.charAt(j) === c;
      const text = source.slice(i + 1, Math.min(j, n));
      literals.push({ quote: c, start: i, end: closed ? j + 1 : j, chunks: [{ text, offset: i + 1 }], value: text });
      i = closed ? j + 1 : j;
      prevSig = c;
      prevWord = '';
      continue;
    }
    if (c === '`') {
      // `value` starts as '' and is settled by scanTemplateBody.
      const token: LiteralToken = { quote: '`', start: i, end: n, chunks: [], value: '' };
      literals.push(token);
      i = scanTemplateBody(token, i + 1);
      prevSig = '`';
      prevWord = '';
      continue;
    }
    if (c === '/' && (REGEX_PREFIX_CHARS.has(prevSig) || (isIdentChar(prevSig) && REGEX_PREFIX_WORDS.has(prevWord)))) {
      let j = i + 1;
      let inClass = false;
      while (j < n) {
        const ch = source.charAt(j);
        if (ch === '\\') {
          j += 2;
          continue;
        }
        if (ch === '\n') break;
        if (ch === '[') inClass = true;
        else if (ch === ']') inClass = false;
        else if (ch === '/' && !inClass) {
          j++;
          break;
        }
        j++;
      }
      while (j < n && /[a-z]/i.test(source.charAt(j))) j++;
      i = j;
      prevSig = 'a';
      prevWord = '';
      continue;
    }
    const top = stack[stack.length - 1];
    if (top && c === '{') top.braceDepth++;
    if (top && c === '}') {
      if (top.braceDepth === 0) {
        stack.pop();
        const token = top.token;
        i = scanTemplateBody(token, i + 1);
        prevSig = '`';
        prevWord = '';
        continue;
      }
      top.braceDepth--;
    }
    if (!/\s/.test(c)) {
      if (isIdentChar(c)) prevWord = isIdentChar(source.charAt(i - 1)) ? prevWord + c : c;
      else prevWord = '';
      prevSig = c;
    }
    i++;
  }

  // A template left open by an unterminated `${` keeps the chunks it has.
  for (const frame of stack) if (frame.token.value === '') frame.token.value = null;

  literals.sort((a, b) => a.start - b.start);
  return { code: out.join(''), literals };
}

/**
 * Removes `/* … *\/` (also multi-line and mid-line) and `// …` comments.
 * String literals (`'…'`, `"…"`, `` `…` ``) are recognised, so the `//` of
 * `'http://…'` stays. Comment characters become spaces and newlines are kept:
 * the output has the same length and the same line numbering as the input.
 */
export function stripComments(source: string): string {
  return lex(source).code;
}

function lineIndex(source: string): (offset: number) => number {
  const starts = [0];
  for (let k = 0; k < source.length; k++) if (source.charAt(k) === '\n') starts.push(k + 1);
  return (offset: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] ?? 0) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

// ---------------------------------------------------------------------------
// Hits and aggregation
// ---------------------------------------------------------------------------

/** One occurrence: 1-based line and the literal it counts against. */
export interface Hit {
  line: number;
  literal: string;
}

export type Matcher = (source: string) => Hit[];

/** Aggregated occurrences of one `(file, literal)` key. */
export interface Found {
  file: string;
  literal: string;
  count: number;
  lines: number[];
}

export function foundKey(file: string, literal: string): string {
  return `${file}\u0000${literal}`;
}

/**
 * Adds the hits of one file to `into`, keyed by `(file, literal)`. Every hit
 * counts: a line with two hits gives 2 (and appears twice in `lines`).
 */
export function aggregateHits(file: string, hits: readonly Hit[], into: Map<string, Found> = new Map()): Map<string, Found> {
  for (const hit of hits) {
    const key = foundKey(file, hit.literal);
    const entry = into.get(key) ?? { file, literal: hit.literal, count: 0, lines: [] };
    entry.count++;
    entry.lines.push(hit.line);
    into.set(key, entry);
  }
  return into;
}

/** Runs `matcher` over repo-relative `files`; results sorted by file, then literal. */
export function scanFiles(files: readonly string[], matcher: Matcher): Found[] {
  const found = new Map<string, Found>();
  for (const file of files) aggregateHits(file, matcher(readRepoFile(file)), found);
  return [...found.values()].sort((a, b) =>
    a.file === b.file ? (a.literal < b.literal ? -1 : a.literal > b.literal ? 1 : 0) : a.file < b.file ? -1 : 1,
  );
}

// ---------------------------------------------------------------------------
// Ledger and the ratchet assertion
// ---------------------------------------------------------------------------

/**
 * `znane`: a known violation, frozen until it is removed. `dozwolone`: a place
 * the architect allows, pointing at the specification section that says so.
 */
export type RatchetKind = 'znane' | 'dozwolone';

/**
 * One ledger entry (criterion 6). No line numbers: lines only appear in the
 * assertion's message.
 */
export interface RatchetEntry {
  /** Repo-relative path, e.g. `'src/server/services/skill-registry.ts'`. */
  file: string;
  /** The matched name (for unions: the members joined with `' | '`). */
  literal: string;
  /** Occurrences in the file. */
  count: number;
  kind: RatchetKind;
  /** Why it is here; non-empty. */
  reason: string;
  /** Required when `kind === 'dozwolone'`: `<spec project id>#<section id>`, e.g. `'app-spec#r8sajsmk'`. */
  anchor?: string;
}

/** Format of a `dozwolone` entry's anchor. */
export const RATCHET_ANCHOR = /^[a-z0-9-]+#[a-z0-9]+$/;

const describeKey = (file: string, literal: string): string => `${file} '${literal}'`;
const describeLines = (lines: readonly number[]): string => (lines.length > 0 ? `linie ${lines.join(', ')}` : 'brak trafień');

/**
 * Every discrepancy between what the scan `found` and the `ledger`, as one
 * message per problem:
 * - a `dozwolone` entry without an anchor or with a malformed one →
 *   `dozwolone bez kotwicy` (criterion 7); an empty `reason`;
 * - a duplicated `(file, literal)` key in the ledger;
 * - a key found in code but not in the ledger → `nowe naruszenie` (criterion 8);
 * - found more than `count` → `nowe naruszenie`; fewer but > 0 →
 *   `zmniejsz liczbę`; 0 → `usuń z listy` (criterion 9).
 * A count message names the file, the literal, the found and the expected
 * count and the lines of the hits.
 */
export function ratchetProblems(found: Iterable<Found>, ledger: readonly RatchetEntry[]): string[] {
  const problems: string[] = [];
  const byKey = new Map<string, RatchetEntry>();

  for (const entry of ledger) {
    const where = describeKey(entry.file, entry.literal);
    if (entry.kind === 'dozwolone' && (entry.anchor === undefined || !RATCHET_ANCHOR.test(entry.anchor))) {
      const got = entry.anchor === undefined ? 'brak anchor' : `anchor '${entry.anchor}'`;
      problems.push(`dozwolone bez kotwicy: ${where} (${got}; wymagany format ${RATCHET_ANCHOR.source}, np. 'app-spec#r8sajsmk')`);
    }
    if (entry.reason.trim() === '') {
      problems.push(`pusty reason: ${where} (każda pozycja listy musi mieć uzasadnienie)`);
    }
    const key = foundKey(entry.file, entry.literal);
    if (byKey.has(key)) {
      problems.push(`zduplikowany klucz na liście: ${where} (klucz (plik, literał) może wystąpić tylko raz)`);
      continue;
    }
    byKey.set(key, entry);
  }

  const seen = new Set<string>();
  for (const f of found) {
    const key = foundKey(f.file, f.literal);
    seen.add(key);
    const entry = byKey.get(key);
    const where = describeKey(f.file, f.literal);
    if (!entry) {
      problems.push(`nowe naruszenie: ${where} — znaleziono ${f.count}, oczekiwano 0 (spoza listy; ${describeLines(f.lines)})`);
    } else if (f.count > entry.count) {
      problems.push(`nowe naruszenie: ${where} — znaleziono ${f.count}, oczekiwano ${entry.count} (${describeLines(f.lines)})`);
    } else if (f.count === 0) {
      problems.push(`usuń z listy: ${where} — znaleziono 0, oczekiwano ${entry.count} (brak trafień)`);
    } else if (f.count < entry.count) {
      problems.push(`zmniejsz liczbę: ${where} — znaleziono ${f.count}, oczekiwano ${entry.count} (${describeLines(f.lines)})`);
    }
  }
  for (const [key, entry] of byKey) {
    if (seen.has(key)) continue;
    problems.push(`usuń z listy: ${describeKey(entry.file, entry.literal)} — znaleziono 0, oczekiwano ${entry.count} (brak trafień)`);
  }
  return problems;
}

/**
 * The ratchet assertion: every discrepancy of `ratchetProblems` is gathered in
 * one failure, so a single run shows all of them.
 */
export function assertRatchet(testName: string, found: Iterable<Found>, ledger: readonly RatchetEntry[]): void {
  const problems = ratchetProblems(found, ledger);
  if (problems.length > 0) {
    expect.fail(`${testName}: ${problems.length} rozbieżności z listą zapadki\n${problems.map((p) => `- ${p}`).join('\n')}`);
  }
}

// ---------------------------------------------------------------------------
// Explicit file sets
// ---------------------------------------------------------------------------

/** Whether a repo-relative path is an existing file. */
export function repoFileExists(file: string): boolean {
  try {
    return statSync(join(REPO_ROOT, file)).isFile();
  } catch {
    return false;
  }
}

/**
 * Checks that every file of an explicitly listed set (owners, skill domain
 * files) exists: a renamed file would otherwise silently drop out of the scan.
 * `exists` defaults to the repository; tests pass an in-memory predicate.
 */
export function assertFilesExist(
  testName: string,
  files: readonly string[],
  exists: (file: string) => boolean = repoFileExists,
): void {
  const missing = files.filter((file) => !exists(file));
  if (missing.length > 0) {
    expect.fail(`${testName}: brak plików z jawnego zbioru (zmiana nazwy wyłączyłaby skan)\n${missing.map((f) => `- ${f}`).join('\n')}`);
  }
}

// ---------------------------------------------------------------------------
// Operands
// ---------------------------------------------------------------------------

/**
 * The operand `X` of a comparison (or the receiver `R` of a call), normalised:
 * whitespace removed, `?.` turned into `.`, non-null `!` dropped.
 */
export interface Operand {
  text: string;
  /** The last identifier, when the operand ends in one (`a?.b!.source` → `source`). */
  last: string | null;
  /** The callee name, when the operand is a call (`getType(p)` → `getType`). */
  call: string | null;
}

export type OperandFilter = (operand: Operand) => boolean;

const OPEN_FOR: Record<string, string> = { ')': '(', ']': '[' };
const CLOSE_FOR: Record<string, string> = { '(': ')', '[': ']' };

function matchingOpenBackward(text: string, closeIdx: number): number {
  const close = text.charAt(closeIdx);
  const open = OPEN_FOR[close];
  let depth = 0;
  for (let k = closeIdx; k >= 0; k--) {
    const c = text.charAt(k);
    if (c === close) depth++;
    else if (c === open) {
      depth--;
      if (depth === 0) return k;
    }
  }
  return -1;
}

function matchingCloseForward(text: string, openIdx: number): number {
  const open = text.charAt(openIdx);
  const close = CLOSE_FOR[open];
  let depth = 0;
  for (let k = openIdx; k < text.length; k++) {
    const c = text.charAt(k);
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return k;
    }
  }
  return -1;
}

/** The member/call chain ending just before `end` (whitespace before `end` skipped). */
function leftOperand(code: string, end: number): string {
  let j = end;
  while (j > 0 && /\s/.test(code.charAt(j - 1))) j--;
  const stop = j;
  while (j > 0) {
    const c = code.charAt(j - 1);
    if (isIdentChar(c) || c === '.' || c === '!' || (c === '?' && code.charAt(j) === '.')) {
      j--;
      continue;
    }
    if (c === ')' || c === ']') {
      const open = matchingOpenBackward(code, j - 1);
      if (open < 0) break;
      j = open;
      continue;
    }
    break;
  }
  return code.slice(j, stop);
}

/** The member/call chain starting at `start` (whitespace after `start` skipped). */
function rightOperand(code: string, start: number): string {
  let j = start;
  while (j < code.length && /\s/.test(code.charAt(j))) j++;
  const from = j;
  while (j < code.length) {
    const c = code.charAt(j);
    if (isIdentChar(c) || c === '.' || (c === '?' && code.charAt(j + 1) === '.') || (c === '!' && code.charAt(j + 1) !== '=')) {
      j++;
      continue;
    }
    if (c === '(' || c === '[') {
      const close = matchingCloseForward(code, j);
      if (close < 0) break;
      j = close + 1;
      continue;
    }
    break;
  }
  return code.slice(from, j);
}

export function describeOperand(raw: string): Operand {
  const text = raw.replace(/\s+/g, '').replace(/\?\./g, '.').replace(/!(?!=)/g, '');
  if (text.endsWith(')')) {
    const open = matchingOpenBackward(text, text.length - 1);
    const callee = open > 0 ? /[\w$]+$/.exec(text.slice(0, open)) : null;
    return { text, last: null, call: callee ? callee[0] : null };
  }
  const last = /[\w$]+$/.exec(text);
  return { text, last: last ? last[0] : null, call: null };
}

// ---------------------------------------------------------------------------
// Matchers
// ---------------------------------------------------------------------------

const isQuoted = (t: LiteralToken): boolean => t.quote !== '`' && t.value !== null;

export interface ComparisonOptions {
  /** Narrows the operand `X` of `X ===/!== L`, `L ===/!== X` and of the `switch` behind `case L:`. */
  operand?: OperandFilter;
  /** Narrows the receiver `R` of `R.has(L)` and `R.includes(L)`. */
  receiver?: OperandFilter;
}

/**
 * Comparisons and calls with a literal `L` (in `'…'` or `"…"`) from `literals`:
 * `X === L`, `X !== L`, `L === X`, `L !== X`, `case L:` (its operand is the one
 * of the nearest preceding `switch (…)` in the same source), `R.has(L)` and
 * `R.includes(L)`. A bare occurrence of the word (object key, array element,
 * label) is no hit.
 */
export function matchComparisons(source: string, literals: Iterable<string>, options: ComparisonOptions = {}): Hit[] {
  const wanted = new Set(literals);
  const { code, literals: tokens } = lex(source);
  const lineOf = lineIndex(source);
  const switches = [...code.matchAll(/\bswitch\s*\(/g)].map((m) => {
    const open = (m.index ?? 0) + m[0].length - 1;
    const close = matchingCloseForward(code, open);
    return { at: m.index ?? 0, operand: code.slice(open + 1, close < 0 ? code.length : close) };
  });
  const passes = (filter: OperandFilter | undefined, raw: string): boolean => !filter || filter(describeOperand(raw));

  const hits: Hit[] = [];
  for (const t of tokens) {
    if (!isQuoted(t) || t.value === null || !wanted.has(t.value)) continue;
    const before = code.slice(Math.max(0, t.start - 200), t.start);
    const after = code.slice(t.end, t.end + 200);
    let hit = false;

    const leftCmp = /[!=]==\s*$/.exec(before);
    const call = /(?:\?\.|\.)\s*(?:has|includes)\s*\(\s*$/.exec(before);
    if (leftCmp) {
      hit = passes(options.operand, leftOperand(code, t.start - leftCmp[0].length));
    } else if (/^\s*[!=]==/.test(after)) {
      const op = /^\s*[!=]==/.exec(after);
      hit = passes(options.operand, rightOperand(code, t.end + (op ? op[0].length : 0)));
    } else if (/\bcase\s+$/.test(before) && /^\s*:/.test(after)) {
      let operand = '';
      for (const s of switches) if (s.at < t.start) operand = s.operand;
      hit = passes(options.operand, operand);
    } else if (call && /^\s*[,)]/.test(after)) {
      hit = passes(options.receiver, leftOperand(code, t.start - call[0].length));
    }
    if (hit) hits.push({ line: lineOf(t.start), literal: t.value });
  }
  return hits;
}

/**
 * A quoted literal from `literals`: `'X'`, `"X"` or a whole template `` `X` ``.
 * A literal is a literal wherever it is written: a `'X'` or `"X"` inside the
 * static text of a longer string literal (e.g. `type="X"` in the prose of a
 * template) counts too, once per occurrence, on its own line.
 */
export function matchQuotedLiterals(source: string, literals: Iterable<string>): Hit[] {
  const wanted = [...new Set(literals)].filter((name) => name.length > 0);
  const wantedSet = new Set(wanted);
  const { literals: tokens } = lex(source);
  const lineOf = lineIndex(source);
  const hits: Array<Hit & { at: number }> = [];
  for (const t of tokens) {
    if (t.value !== null && wantedSet.has(t.value)) {
      hits.push({ at: t.start, line: lineOf(t.start), literal: t.value });
      continue;
    }
    for (const chunk of t.chunks) {
      for (const name of wanted) {
        for (const quote of ["'", '"']) {
          if (quote === t.quote) continue;
          const needle = `${quote}${name}${quote}`;
          let idx = chunk.text.indexOf(needle);
          while (idx !== -1) {
            hits.push({ at: chunk.offset + idx, line: lineOf(chunk.offset + idx), literal: name });
            idx = chunk.text.indexOf(needle, idx + needle.length);
          }
        }
      }
    }
  }
  return hits.sort((a, b) => a.at - b.at).map(({ line, literal }) => ({ line, literal }));
}

/** Index of the last non-whitespace character before `idx`, or -1. */
function prevNonSpace(text: string, idx: number): number {
  let k = idx - 1;
  while (k >= 0 && /\s/.test(text.charAt(k))) k--;
  return k;
}

/** Index of the first non-whitespace character at or after `idx`, or -1. */
function nextNonSpace(text: string, idx: number): number {
  let k = idx;
  while (k < text.length && /\s/.test(text.charAt(k))) k++;
  return k < text.length ? k : -1;
}

/**
 * A closed union (`'a' | 'b'`) or an array (`['a', 'b']`) of quoted literals:
 * at least two elements, every one in `members`, at least one outside
 * `ambiguous`. A union is judged whole: a non-literal member before the first
 * literal (`Foo | 'a' | 'b'`) or after the last one (`'a' | 'b' | string`)
 * makes it no hit; a leading `|` of a union written one member per line
 * (`type S = | 'a' | 'b'`) is no member. Whitespace between elements (newlines included) is collapsed,
 * so a union written one member per line counts. The hit's literal is the
 * elements in source order joined with `' | '`; its line is the first element's.
 */
export function matchLiteralUnions(source: string, members: Iterable<string>, ambiguous: Iterable<string> = []): Hit[] {
  const inSet = new Set(members);
  const vague = new Set(ambiguous);
  const { code, literals: tokens } = lex(source);
  const lineOf = lineIndex(source);
  const hits: Hit[] = [];

  let k = 0;
  while (k < tokens.length) {
    const first = tokens[k];
    if (!first || !isQuoted(first)) {
      k++;
      continue;
    }
    let separator: '|' | ',' | null = null;
    let m = k;
    for (;;) {
      const cur = tokens[m];
      const next = tokens[m + 1];
      if (!cur || !next || !isQuoted(next)) break;
      const gap = code.slice(cur.end, next.start);
      const s = /^\s*\|\s*$/.test(gap) ? '|' : /^\s*,\s*$/.test(gap) ? ',' : null;
      if (!s || (separator && s !== separator)) break;
      separator = s;
      m++;
    }
    const run = tokens.slice(k, m + 1);
    k = m + 1;
    if (run.length < 2) continue;
    const last = run[run.length - 1];
    if (separator === ',') {
      const opened = code.charAt(prevNonSpace(code, first.start)) === '[';
      const closed = last ? /^\s*,?\s*\]/.test(code.slice(last.end)) : false;
      if (!opened || !closed) continue;
    }
    if (separator === '|') {
      const op = prevNonSpace(code, first.start);
      if (op >= 0 && (code.charAt(op) === '|' || code.charAt(op) === '&')) {
        const ahead = prevNonSpace(code, op);
        if (ahead >= 0 && /[\w$)\]}>'"`]/.test(code.charAt(ahead))) continue;
      }
      const nextOp = last ? nextNonSpace(code, last.end) : -1;
      if (nextOp >= 0 && (code.charAt(nextOp) === '|' || code.charAt(nextOp) === '&')) continue;
    }
    const values = run.map((t) => t.value ?? '');
    if (!values.every((v) => inSet.has(v))) continue;
    if (values.every((v) => vague.has(v))) continue;
    hits.push({ line: lineOf(first.start), literal: values.join(' | ') });
  }
  return hits;
}

/** Code ending in `from` / `import` (word, not a member `.import`). */
const SPECIFIER_AFTER_KEYWORD = /(?:^|[^\w$.])(?:from|import)\s*$/;
/** Code ending in `import(` / `require(` (first argument). */
const SPECIFIER_AFTER_CALL = /(?:^|[^\w$.])(?:import|require)\s*\(\s*$/;

/**
 * Whether the literal token is a module specifier: the code before it
 * (comments blanked, whitespace skipped) ends in `from` (`import … from`,
 * `export … from`, also `import type`, `export type`, `export * from`),
 * `import` (side-effect import `import '…'`), `import(` (dynamic import) or
 * `require(`. `code` is the comment-blanked source from `lex`.
 */
export function isModuleSpecifier(code: string, token: LiteralToken): boolean {
  const before = code.slice(Math.max(0, token.start - 200), token.start);
  return SPECIFIER_AFTER_KEYWORD.test(before) || SPECIFIER_AFTER_CALL.test(before);
}

function isSegmentBoundaryBefore(text: string, idx: number): boolean {
  if (idx === 0) return true;
  const c = text.charAt(idx - 1);
  return c === '.' || c === '/' || text.slice(idx - 2, idx) === '__';
}

function isSegmentBoundaryAfter(text: string, idx: number): boolean {
  if (idx === text.length) return true;
  const c = text.charAt(idx);
  return c === '.' || c === '/' || text.slice(idx, idx + 2) === '__';
}

/**
 * An MCP server name from `names` inside any string literal: the whole literal,
 * or a segment bounded by the literal's edge (a `${…}` counts as one) or by a
 * separator `.`, `/` or `__` (`mcp__skill-tools__list` holds `skill-tools`).
 * A name inside a longer word is no hit: `spec-skill-tools` does not hold
 * `skill-tools`. A module specifier (`isModuleSpecifier`) is skipped whole.
 */
export function matchServerNames(source: string, names: Iterable<string>): Hit[] {
  const wanted = [...new Set(names)].filter((name) => name.length > 0);
  const { code, literals: tokens } = lex(source);
  const lineOf = lineIndex(source);
  const hits: Array<Hit & { at: number }> = [];
  for (const t of tokens) {
    // Architect's decision: a module path points at the owner's file, not at
    // an MCP server name, so a module specifier is never a T12 hit.
    if (isModuleSpecifier(code, t)) continue;
    for (const chunk of t.chunks) {
      for (const name of wanted) {
        let idx = chunk.text.indexOf(name);
        while (idx !== -1) {
          if (isSegmentBoundaryBefore(chunk.text, idx) && isSegmentBoundaryAfter(chunk.text, idx + name.length)) {
            hits.push({ at: chunk.offset + idx, line: lineOf(chunk.offset + idx), literal: name });
          }
          idx = chunk.text.indexOf(name, idx + 1);
        }
      }
    }
  }
  return hits.sort((a, b) => a.at - b.at).map(({ line, literal }) => ({ line, literal }));
}

/**
 * A route whose first segment is in `segments`: a string literal starting with
 * `/` (or `/api/`, whose next segment is then the first one), the segment
 * followed by `/`, `?`, `${` or the end of the literal. The hit's literal is
 * the route prefix: `'/skills'` or `'/api/skills'`. Paths that do not start
 * with `/` (`.claude4spec/skills/`, `http://host/skills`) and routes with
 * another first segment (`/pages/skills`) are no hit. A module specifier
 * (`isModuleSpecifier`) is skipped whole.
 */
export function matchRouteSegments(source: string, segments: Iterable<string>): Hit[] {
  const wanted = new Set(segments);
  const { code, literals: tokens } = lex(source);
  const lineOf = lineIndex(source);
  const hits: Hit[] = [];
  for (const t of tokens) {
    // Architect's decision: a module path points at the owner's file, not at
    // a REST route, so a module specifier is never a T12 hit.
    if (isModuleSpecifier(code, t)) continue;
    const head = t.chunks[0];
    if (!head || !head.text.startsWith('/')) continue;
    const prefix = head.text.startsWith('/api/') ? '/api/' : '/';
    const rest = head.text.slice(prefix.length);
    const segment = /^[^/?]*/.exec(rest)?.[0] ?? '';
    if (wanted.has(segment)) hits.push({ line: lineOf(t.start), literal: prefix + segment });
  }
  return hits;
}
