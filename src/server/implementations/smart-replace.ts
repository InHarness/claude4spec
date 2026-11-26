import { preview, whitespaceNormalizedMatches } from '../services/text-edits.js';

/**
 * 2.1.106 (M65 `eyds5h71`, `375hk4e0`, `hx14ewqm`, `y0vekwau`) — the matching
 * engine of `smart_replace`: find-and-replace edits on the text of one code
 * file, in levels.
 *
 * The edit's shape and its count are M43's diff-mode contract (`z4m9jx20`,
 * `26e6sxo9`): `textEdits` of `{ find, replaceWith, expectedMatches? }`,
 * `expectedMatches` omitted = exactly one, the batch a SET counted on the text
 * before the write, the number of replacements always returned. Three
 * departures, on purpose (M65 `eyds5h71`):
 *
 * - **not literal-only** (from M43 `literal-match`): `exact` (line endings of
 *   `find` made the file's), then `trailing-whitespace`, then `indentation`
 *   (whole lines, one shift in the file's indentation unit, `replaceWith`
 *   shifted by it). The first level with a hit decides; a lower level never
 *   adds hits to a higher one. `inner-whitespace` is diagnosis only;
 * - **one echo** (from M43 `echo-free`): `matchedText`, the file lines a
 *   tolerant level actually replaced;
 * - **lines, not anchors** (from M43 `match-count-declared`): code files have
 *   no anchors, so a hit is addressed by its line numbers.
 *
 * No regular expression over the caller's text, no edit distance, and no level
 * skips a character other than whitespace.
 *
 * Pure: it reads the text it is handed and returns the new text or a refusal;
 * `CodeWriter.smartReplace` owns the file, its bytes and its guards.
 */

export type MatchLevel = 'exact' | 'trailing-whitespace' | 'indentation';
export type MatchMode = 'smart' | 'literal';

export interface SmartTextEdit {
  find: string;
  replaceWith: string;
  expectedMatches?: number | 'all';
}

export interface LineRange {
  startLine: number;
  endLine: number;
}

export interface SmartEditReport {
  matchedBy: MatchLevel;
  /** Where each replacement now sits in the new text, 1-based lines. */
  ranges: LineRange[];
  /**
   * Tolerant levels only: the file lines actually replaced.
   * ASSUMPTION:dev-1066 — several hits of one edit are joined in line order,
   * separated by a line `…`; `ranges` are the replacements' lines in the NEW
   * text (where to re-read), the refusals' `lines` / `ranges` the old text's.
   */
  matchedText?: string;
}

export type SmartReplaceOutcome =
  | { ok: true; text: string; replacements: number; edits: SmartEditReport[] }
  | {
      ok: false;
      code: 'FIND_NOT_FOUND' | 'MATCH_COUNT_MISMATCH' | 'INVALID_ARGUMENT';
      message: string;
      hint: string;
      data: Record<string, unknown>;
    };

/** One line of the text: offsets of its content and of the next line; `content` has no line ending. */
interface Line {
  start: number;
  end: number;
  next: number;
  content: string;
}

/** One hit: a span of the text and the bytes that replace it. */
interface Hit {
  start: number;
  end: number;
  replacement: string;
  /** 0-based lines of the old text the hit covers. */
  first: number;
  last: number;
}

function indexLines(text: string): Line[] {
  const lines: Line[] = [];
  let at = 0;
  while (at < text.length) {
    const nl = text.indexOf('\n', at);
    if (nl === -1) {
      lines.push({ start: at, end: text.length, next: text.length, content: text.slice(at) });
      break;
    }
    const end = nl > at && text[nl - 1] === '\r' ? nl - 1 : nl;
    lines.push({ start: at, end, next: nl + 1, content: text.slice(at, end) });
    at = nl + 1;
  }
  return lines;
}

/** 0-based index of the line holding `offset`. */
function lineOf(lines: readonly Line[], offset: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid]!.start <= offset) lo = mid;
    else hi = mid - 1;
  }
  return Math.max(0, lo);
}

function occurrences(haystack: string, needle: string): number[] {
  const out: number[] = [];
  if (needle === '') return out;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) out.push(at);
  return out;
}

const toLf = (s: string) => s.replace(/\r\n/g, '\n');
const toEol = (s: string, eol: string) => (eol === '\r\n' ? toLf(s).replace(/\n/g, '\r\n') : toLf(s));
const trimEnd = (s: string) => s.replace(/[ \t\f\v\r]+$/, '');
const leading = (s: string) => /^[ \t]*/.exec(s)![0];
const blank = (s: string) => s.trim() === '';
const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The lines of `find` (LF), without the empty element a final newline leaves; and whether it ends with one. */
function findLines(findLf: string): { lines: string[]; endsWithNewline: boolean } {
  const lines = findLf.split('\n');
  const endsWithNewline = findLf.endsWith('\n');
  if (endsWithNewline) lines.pop();
  return { lines, endsWithNewline };
}

function hitAt(lines: readonly Line[], start: number, end: number, replacement: string): Hit {
  return { start, end, replacement, first: lineOf(lines, start), last: lineOf(lines, Math.max(start, end - 1)) };
}

// ── level 1: exact ────────────────────────────────────────────────────────────

function exactHits(text: string, lines: readonly Line[], edit: SmartTextEdit, eol: string): Hit[] {
  const find = toEol(edit.find, eol);
  const replacement = toEol(edit.replaceWith, eol);
  return occurrences(text, find).map((at) => hitAt(lines, at, at + find.length, replacement));
}

// ── level 2: trailing whitespace ──────────────────────────────────────────────

function trailingHits(text: string, lines: readonly Line[], edit: SmartTextEdit, eol: string): Hit[] {
  const needle = toLf(edit.find).split('\n').map(trimEnd).join('\n');
  if (blank(needle)) return [];
  // The text with every line's trailing whitespace removed, LF-separated, and the offset of each line in it.
  const trimmed = lines.map((l) => trimEnd(l.content));
  const nStart: number[] = [];
  let flat = '';
  lines.forEach((l, i) => {
    nStart.push(flat.length);
    flat += trimmed[i];
    if (l.next > l.end) flat += '\n';
  });
  const back = (o: number): number => {
    if (o >= flat.length) return text.length;
    let i = 0;
    while (i + 1 < lines.length && nStart[i + 1]! <= o) i += 1;
    const col = o - nStart[i]!;
    // At the end of a trimmed line the span reaches past the line's trailing whitespace.
    if (col > 0 && col >= trimmed[i]!.length) return lines[i]!.end;
    return lines[i]!.start + col;
  };
  const replacement = toEol(edit.replaceWith, eol);
  return occurrences(flat, needle).map((o) => hitAt(lines, back(o), back(o + needle.length), replacement));
}

// ── level 3: indentation ──────────────────────────────────────────────────────

/** The file's indentation unit: the first character of the first indented line, a space by default. */
function indentUnit(lines: readonly Line[]): string {
  for (const l of lines) {
    const c = l.content[0];
    if ((c === '\t' || c === ' ') && !blank(l.content)) return c;
  }
  return ' ';
}

/**
 * The shift of the file block `lines[s..s+k)` against `find`, or `null` when
 * the block does not match at this level. Lines compare without indentation
 * and without trailing whitespace (the levels are cumulative); blank lines
 * match blank lines and carry no shift.
 *
 * ASSUMPTION:dev-1065 — the shift is counted in characters of the file
 * block's indentation character (tab or space); a `find` indented with the
 * other character matches only where its own indentation is empty.
 */
function indentationShift(lines: readonly Line[], s: number, find: readonly string[]): { delta: number; unit: string | null } | null {
  let delta: number | null = null;
  let fileChar: string | null = null;
  let findChar: string | null = null;
  for (let i = 0; i < find.length; i += 1) {
    const f = find[i]!;
    const l = lines[s + i]!.content;
    if (blank(f) !== blank(l)) return null;
    if (blank(f)) continue;
    if (f.trim() !== l.trim()) return null;
    const li = leading(l);
    const fi = leading(f);
    for (const c of li) {
      if (fileChar === null) fileChar = c;
      else if (c !== fileChar) return null; // a block with mixed indentation
    }
    for (const c of fi) {
      if (findChar === null) findChar = c;
      else if (c !== findChar) return null;
    }
    const d = li.length - fi.length;
    if (delta === null) delta = d;
    else if (d !== delta) return null; // not one shift for the whole block
  }
  if (delta === null) return null;
  // The shift is counted in the file's unit: a `find` indented with the other character does not match.
  if (fileChar !== null && findChar !== null && fileChar !== findChar) return null;
  return { delta, unit: fileChar ?? findChar };
}

function reindent(textLf: string, delta: number, unit: string): string {
  if (delta === 0) return textLf;
  return textLf
    .split('\n')
    .map((line) => {
      if (blank(line)) return line;
      if (delta > 0) return unit.repeat(delta) + line;
      let k = 0;
      while (k < -delta && line[k] === unit) k += 1;
      return line.slice(k);
    })
    .join('\n');
}

function indentationHits(text: string, lines: readonly Line[], edit: SmartTextEdit, eol: string): Hit[] {
  const { lines: find, endsWithNewline } = findLines(toLf(edit.find));
  if (find.length === 0 || find.every(blank)) return [];
  const fallbackUnit = indentUnit(lines);
  const hits: Hit[] = [];
  for (let s = 0; s + find.length <= lines.length; ) {
    const shift = indentationShift(lines, s, find);
    if (shift === null) {
      s += 1;
      continue;
    }
    const last = lines[s + find.length - 1]!;
    const end = endsWithNewline ? last.next : last.end;
    const replacement = toEol(reindent(toLf(edit.replaceWith), shift.delta, shift.unit ?? fallbackUnit), eol);
    hits.push({ start: lines[s]!.start, end, replacement, first: s, last: s + find.length - 1 });
    s += find.length;
  }
  return hits;
}

// ── level 4: inner whitespace — diagnosis only ────────────────────────────────

function innerWhitespaceCandidate(lines: readonly Line[], findLf: string): { startLine: number; endLine: number; text: string } | null {
  const { lines: find } = findLines(findLf);
  if (find.length === 0 || find.every(blank)) return null;
  const want = find.map(collapse);
  for (let s = 0; s + find.length <= lines.length; s += 1) {
    const ok =
      find.length === 1
        ? collapse(lines[s]!.content).includes(want[0]!)
        : want.every((w, i) => collapse(lines[s + i]!.content) === w);
    if (ok) {
      return {
        startLine: s + 1,
        endLine: s + find.length,
        text: lines.slice(s, s + find.length).map((l) => l.content).join('\n'),
      };
    }
  }
  return null;
}

// ── the miss diagnosis ────────────────────────────────────────────────────────

interface Divergence {
  findLine: number;
  findText: string;
  fileLine: number | null;
  fileText: string | null;
}

/**
 * Where `find` diverged: the file line where its longest prefix starts —
 * counted in lines at the `indentation` level, in characters for a one-line
 * `find` (or when no whole line matches) — and the `find` line where the match
 * stopped, with that file line.
 */
function divergence(text: string, lines: readonly Line[], findLf: string): {
  longestPrefix: { line: number; lines?: number; chars?: number } | null;
  divergence: Divergence;
} {
  const { lines: find } = findLines(findLf);
  const eq3 = (f: string, l: string) => (blank(f) ? blank(l) : f.trim() === l.trim());
  if (find.length > 1) {
    let best = 0;
    let at = -1;
    for (let s = 0; s < lines.length; s += 1) {
      let c = 0;
      while (c < find.length && s + c < lines.length && eq3(find[c]!, lines[s + c]!.content)) c += 1;
      if (c > best) {
        best = c;
        at = s;
      }
    }
    if (best > 0) {
      let stop = best;
      if (best === find.length) {
        // Every line matches without indentation: the shift is what diverges — the first line off the first shift.
        // A `find` of blank lines only has no shift to compare: its whitespace diverges on the first line.
        const nb = find.map((f, i) => ({ f, l: lines[at + i]!.content })).filter((p) => !blank(p.f));
        if (nb.length === 0) {
          stop = 0;
        } else {
          const d0 = leading(nb[0]!.l).length - leading(nb[0]!.f).length;
          const off = find.findIndex((f, i) => !blank(f) && leading(lines[at + i]!.content).length - leading(f).length !== d0);
          stop = off === -1 ? 0 : off;
        }
      }
      const fileIdx = at + stop;
      return {
        longestPrefix: { line: at + 1, lines: best },
        divergence: {
          findLine: stop + 1,
          findText: find[stop] ?? '',
          fileLine: fileIdx < lines.length ? fileIdx + 1 : null,
          fileText: fileIdx < lines.length ? lines[fileIdx]!.content : null,
        },
      };
    }
  }
  // In characters: the longest prefix of the first line (indentation dropped) that occurs in the text.
  const first = (find[0] ?? '').replace(/^[ \t]+/, '');
  let lo = 0;
  let hi = first.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (text.includes(first.slice(0, mid))) lo = mid;
    else hi = mid - 1;
  }
  if (lo === 0) {
    return { longestPrefix: null, divergence: { findLine: 1, findText: find[0] ?? '', fileLine: null, fileText: null } };
  }
  const idx = lineOf(lines, text.indexOf(first.slice(0, lo)));
  return {
    longestPrefix: { line: idx + 1, chars: lo },
    divergence: { findLine: 1, findText: find[0] ?? '', fileLine: idx + 1, fileText: lines[idx]!.content },
  };
}

// ── the batch ─────────────────────────────────────────────────────────────────

const LEVELS: ReadonlyArray<{ level: MatchLevel; hits: typeof exactHits }> = [
  { level: 'exact', hits: exactHits },
  { level: 'trailing-whitespace', hits: trailingHits },
  { level: 'indentation', hits: indentationHits },
];

/**
 * Apply `edits` to `text` (no BOM; its line endings as on disk), all or none.
 * Every `find` is matched on the text before the call. Refusals come back as
 * data: `FIND_NOT_FOUND` (every missed edit at once, with its diagnosis),
 * `MATCH_COUNT_MISMATCH` (level, actual count and the line of every hit), and
 * `INVALID_ARGUMENT` for overlapping edits only.
 */
export function smartReplaceText(text: string, edits: readonly SmartTextEdit[], mode: MatchMode = 'smart'): SmartReplaceOutcome {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = indexLines(text);
  const levels = mode === 'literal' ? LEVELS.slice(0, 1) : LEVELS;

  const found = edits.map((edit, index) => {
    for (const { level, hits } of levels) {
      const h = hits(text, lines, edit, eol);
      if (h.length > 0) return { edit, index, level, hits: h };
    }
    return { edit, index, level: null as MatchLevel | null, hits: [] as Hit[] };
  });

  const missing = found.filter((f) => f.level === null);
  if (missing.length > 0) {
    return {
      ok: false,
      code: 'FIND_NOT_FOUND',
      message: `no match for ${missing.length === 1 ? 'one find' : `${missing.length} finds`} in the file${mode === 'literal' ? ' (literal matching)' : ''}`,
      hint: 'fix `find` from `divergence` (the find line where the match stopped, with the file line there) or take the lines of `candidate`, then retry; nothing was changed',
      data: {
        edits: missing.map((f) => {
          const findLf = toLf(f.edit.find);
          const d = divergence(text, lines, findLf);
          return {
            edit: f.index,
            find: preview(f.edit.find),
            matchesAfterWhitespaceNormalization: whitespaceNormalizedMatches(text, f.edit.find),
            longestPrefix: d.longestPrefix,
            divergence: d.divergence,
            candidate: innerWhitespaceCandidate(lines, findLf),
          };
        }),
      },
    };
  }

  const miscounted = found.filter((f) => {
    const want = f.edit.expectedMatches ?? 1;
    // `"all"` replaces exact hits only: on a tolerant level it would be a mass edit on "close enough".
    if (want === 'all') return f.level !== 'exact';
    return f.hits.length !== want;
  });
  if (miscounted.length > 0) {
    return {
      ok: false,
      code: 'MATCH_COUNT_MISMATCH',
      message: `${miscounted.length === 1 ? 'one find' : `${miscounted.length} finds`} matched a different number of times than declared`,
      hint: 'narrow `find` with surrounding lines, or state the count in `expectedMatches` (`"all"` replaces exact matches only); nothing was changed',
      data: {
        edits: miscounted.map((f) => ({
          edit: f.index,
          find: preview(f.edit.find),
          matchedBy: f.level,
          expectedMatches: f.edit.expectedMatches ?? 1,
          actualMatches: f.hits.length,
          lines: f.hits.map((h) => h.first + 1),
          ranges: f.hits.map((h) => ({ startLine: h.first + 1, endLine: h.last + 1 })),
        })),
      },
    };
  }

  const spans = found
    .flatMap((f) => f.hits.map((h) => ({ ...h, index: f.index })))
    .sort((a, b) => a.start - b.start);
  for (let i = 1; i < spans.length; i += 1) {
    const prev = spans[i - 1]!;
    const cur = spans[i]!;
    if (cur.start < prev.end) {
      return {
        ok: false,
        code: 'INVALID_ARGUMENT',
        message: `edits ${prev.index} and ${cur.index} overlap (lines ${prev.first + 1}–${prev.last + 1} and ${cur.first + 1}–${cur.last + 1})`,
        hint: 'the edits of one call are a set matched on the file before the call: make them disjoint, or merge them into one edit; nothing was changed',
        data: { edits: [prev.index, cur.index] },
      };
    }
  }

  // Apply, and note where each replacement lands in the new text.
  let out = '';
  let cursor = 0;
  const landed: Array<{ index: number; from: number; to: number }> = [];
  for (const s of spans) {
    out += text.slice(cursor, s.start);
    const from = out.length;
    out += s.replacement;
    landed.push({ index: s.index, from, to: out.length });
    cursor = s.end;
  }
  out += text.slice(cursor);

  const newLines = indexLines(out);
  const total = Math.max(1, newLines.length);
  const clamp = (n: number) => Math.min(Math.max(1, n), total);
  const reports: SmartEditReport[] = found.map((f) => {
    const ranges = landed
      .filter((l) => l.index === f.index)
      .map((l) => {
        const startLine = clamp(lineOf(newLines, l.from) + 1);
        const endLine = l.to > l.from ? clamp(lineOf(newLines, l.to - 1) + 1) : startLine;
        return { startLine, endLine };
      });
    const report: SmartEditReport = { matchedBy: f.level!, ranges };
    if (f.level !== 'exact') {
      report.matchedText = f.hits
        .map((h) => lines.slice(h.first, h.last + 1).map((l) => l.content).join('\n'))
        .join('\n…\n');
    }
    return report;
  });

  return { ok: true, text: out, replacements: spans.length, edits: reports };
}
