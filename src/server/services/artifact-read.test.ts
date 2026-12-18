import { describe, expect, it } from 'vitest';
import {
  applyArtifactRange,
  budgetArtifactContent,
  readArtifactWindow,
  windowBody,
  readArtifact,
  artifactReadBudget,
  artifactResponseChars,
  ARTIFACT_FAMILY_ERROR_CODES,
  type ArtifactOutlineEntry,
  type ArtifactRange,
} from './artifact-read.js';
import { createHash } from 'node:crypto';
import {
  ARTIFACT_READ_FAMILY,
  ARTIFACT_ROOT_KIND,
  artifactHeaderContract,
  type ArtifactKind,
} from './artifact-registry.js';
import { kindSelects } from '../../shared/root-kinds.js';
import { DEFAULT_BUDGET_CHARS, HUNK_WINDOW_CHARS, MAX_ANCHORS_PER_CALL, MAX_PATTERN_CHARS } from '../discovery/budget.js';
import { DomainError } from './tags.js';

const KINDS: ArtifactKind[] = ['brief', 'patch', 'plan'];
const FILE = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n');

describe('artifact read family — one window, one taxonomy (0.2.40)', () => {
  it('[ac:ac-get-brief-ma-okno-odczytu-range-i-jaw] range returns the named window, with no sectionIndexed gate to pass', () => {
    // 2.1.8: no artifact root kind selects the section indexer, so there is
    // nothing a gate could gate: a window is unconditionally the right question.
    for (const kind of KINDS) expect(kindSelects(ARTIFACT_ROOT_KIND[kind], 'm06-section-indexer')).toBe(false);

    expect(applyArtifactRange(FILE, { start: 3, end: 5 }, { kind: 'brief', path: 'b.md' })).toBe(
      'line 3\nline 4\nline 5',
    );
    // No range at all is the whole file — the window is opt-in, not imposed.
    expect(applyArtifactRange(FILE, undefined, { kind: 'brief', path: 'b.md' })).toBe(FILE);
  });

  it('[ac:ac-get-brief-ma-okno-odczytu-range-i-jaw] over-budget content read WITHOUT a range comes back truncated, pointing at range', () => {
    const huge = 'x'.repeat(DEFAULT_BUDGET_CHARS + 5_000);
    const out = budgetArtifactContent(huge, { kind: 'brief', path: 'big.md' });

    expect(out.truncated).toBe(true);
    expect(out.content.length).toBe(DEFAULT_BUDGET_CHARS);
    // The hint is UNCONDITIONAL here, unlike get_page's: a brief has exactly one
    // way to be resumed, so there is no branch that could propose a refused call.
    expect(out.truncationHint).toContain('range');
    expect(out.truncationHint).toContain('big.md');
  });

  it('a window that fits carries no marker — absence of `truncated` is the guarantee it is complete', () => {
    const out = readArtifactWindow(FILE, { start: 1, end: 3 }, { kind: 'plan', path: 'p.md' });
    expect(out.truncated).toBeUndefined();
    expect(out.truncationHint).toBeUndefined();
    expect(out.content).toBe('line 1\nline 2\nline 3');
  });

  it('[ac:ac-rodzina-odczytu-artefaktu-wspolna-tak] a range past the end of the file is INVALID_ARGUMENT STATING the size — identically for all three kinds', () => {
    for (const kind of KINDS) {
      let thrown: DomainError | undefined;
      try {
        applyArtifactRange(FILE, { start: 500, end: 600 }, { kind, path: `x.md` });
      } catch (err) {
        thrown = err as DomainError;
      }
      expect(thrown, `${kind} must refuse a window past EOF`).toBeInstanceOf(DomainError);
      // The same code for every kind: none invents its own variant.
      expect(thrown!.code).toBe('INVALID_ARGUMENT');
      // ...and the size is the number that makes the next call obvious. Without
      // it the caller is told "no" and given nothing to correct with — which is
      // exactly what `slice`'s silent clamp to '' does instead.
      expect(thrown!.message).toContain('10 lines');
      expect(thrown!.message).toContain(kind);
    }
  });

  it('[ac:ac-rodzina-odczytu-artefaktu-wspolna-tak] a structurally invalid range is refused the same way, for every kind', () => {
    for (const kind of KINDS) {
      for (const range of [{ start: 0, end: 3 }, { start: 5, end: 2 }]) {
        expect(() => applyArtifactRange(FILE, range, { kind, path: 'x.md' })).toThrowError(
          expect.objectContaining({ code: 'INVALID_ARGUMENT' }),
        );
      }
    }
  });

  it('[ac:ac-rodzina-odczytu-artefaktu-wspolna-tak] IMMUTABLE_FIELD stays the family code, shared rather than re-invented per kind', () => {
    expect(ARTIFACT_FAMILY_ERROR_CODES).toContain('IMMUTABLE_FIELD');
    // Every kind's frontmatter contract names what may change; the REFUSAL for
    // everything else is one code, owned by the family.
    // 2.1.8: the contract is the header contract of the kind's file map.
    for (const kind of KINDS) {
      expect(artifactHeaderContract(kind).mutable.length).toBeGreaterThan(0);
      expect(artifactHeaderContract(kind).immutable.length).toBeGreaterThan(0);
    }
  });

  /**
   * The rule is not "every kind has all five" — it is that every kind has
   * WRITTEN DOWN an answer for all five (2.1.193, M36 `9p8nltkf`: the fifth is
   * thread isolation). `n/a — <reason>` is legal and
   * sufficient; silence is the specification error, because an unrecorded gap
   * is indistinguishable from an unnoticed one.
   */
  it('[ac:ac-kazda-pozycja-rodziny-odczytu-artefak] every kind declares a value for all five positions of the read family', () => {
    const positions = ['list', 'getWithReadContract', 'search', 'responseBudget', 'threadIsolation'] as const;
    for (const kind of KINDS) {
      const family = ARTIFACT_READ_FAMILY[kind];
      for (const position of positions) {
        const value = family[position];
        expect(typeof value, `${kind}.${position} must be declared`).toBe('string');
        expect(value.trim().length, `${kind}.${position} must not be empty`).toBeGreaterThan(0);
      }
    }
  });

  it('[ac:ac-kazda-pozycja-rodziny-odczytu-artefak] every kind declares thread isolation, from its owner (plan M10, brief M21, patch M23)', () => {
    expect(ARTIFACT_READ_FAMILY.plan.threadIsolation).toMatch(/^tak — M10 m10mcp00/);
    expect(ARTIFACT_READ_FAMILY.brief.threadIsolation).toMatch(/^tak — M21 01ytpznn/);
    expect(ARTIFACT_READ_FAMILY.patch.threadIsolation).toMatch(/^tak — M23 m23mcp01/);
    // The internal get_patch takes no path any more (M23 m23mcp01, 2.1.193).
    expect(ARTIFACT_READ_FAMILY.patch.getWithReadContract).toMatch(/get_patch\(\{ range\?/);
    expect(ARTIFACT_READ_FAMILY.patch.getWithReadContract).not.toContain('get_patch({ path');
    expect(ARTIFACT_READ_FAMILY.patch.getWithReadContract).not.toContain('path defaults');
  });

  it('[ac:ac-kazda-pozycja-rodziny-odczytu-artefak] get_<kind> declares the read contract and the budget declares the degradation order', () => {
    for (const kind of KINDS) {
      const family = ARTIFACT_READ_FAMILY[kind];
      expect(family.getWithReadContract).toContain(`get_${kind}(`);
      expect(family.getWithReadContract).toContain('read contract');
      for (const param of ['range', 'stat', 'query', 'regex', 'limit', 'offset', 'hash']) {
        expect(family.getWithReadContract, `${kind}: ${param}`).toContain(`${param}?`);
      }
      expect(family.getWithReadContract).toMatch(/content, outline .* or hits/);
      expect(family.responseBudget).toContain('degradation order');
      expect(family.responseBudget).toMatch(/header, then outline, then windows or hits/);
      expect(family.responseBudget).toContain('truncationHint');
    }
  });

  it("[ac:ac-kazda-pozycja-rodziny-odczytu-artefak] the missing brief search is recorded as a named gap, not left silent", () => {
    // This is the point of the rule: `search_briefs` does not exist, and that
    // absence is now a written `n/a` with a reason someone can pick up.
    expect(ARTIFACT_READ_FAMILY.brief.search).toMatch(/^n\/a — /);
    expect(ARTIFACT_READ_FAMILY.brief.search).toContain('search_briefs');
  });

  /**
   * The window used to be handed to `gray-matter` a second time, and a window is
   * an arbitrary line slice: its first line is `---` far more often than one
   * would guess — the frontmatter's own closing fence is the natural start of a
   * second page, and a thematic break in the body is `---` too. Re-parsing then
   * either swallowed real body text into frontmatter or threw a raw YAML error
   * out of a perfectly valid read.
   */
  describe('[ac:ac-get-brief-ma-okno-odczytu-range-i-jaw] the window is returned, not re-parsed', () => {
    const file = ['---', 'type: brief', 'to_release: 0.2.40', '---', '', '# Title', 'prose', '', '---', '', 'after the break', 'tail'].join('\n');

    it('a window starting on a body-level thematic break keeps every line it selected', () => {
      // Line 9 is the `---` in the BODY. The old code read it as the opening
      // fence of a frontmatter block and consumed the lines under it as YAML.
      const windowed = applyArtifactRange(file, { start: 9, end: 12 }, { kind: 'brief', path: 'b.md' });
      expect(windowBody(file, windowed, 9)).toBe('---\n\nafter the break\ntail');
    });

    it("a window starting on the frontmatter's closing fence loses no body line", () => {
      const windowed = applyArtifactRange(file, { start: 4, end: 7 }, { kind: 'brief', path: 'b.md' });
      // Line 4 IS the closing fence, so exactly that one line is frontmatter.
      expect(windowBody(file, windowed, 4)).toBe('\n# Title\nprose');
    });

    it('a window that starts at line 1 still has the frontmatter block stripped from its body', () => {
      const windowed = applyArtifactRange(file, { start: 1, end: 7 }, { kind: 'brief', path: 'b.md' });
      expect(windowBody(file, windowed, 1)).toBe('\n# Title\nprose');
    });

    it('a file with no frontmatter has nothing stripped from any window', () => {
      const plain = ['# Title', 'a', 'b'].join('\n');
      expect(windowBody(plain, plain, 1)).toBe(plain);
    });
  });

  describe('readArtifact — the read contract (2.2.10)', () => {
    it('[ac:ac-domyslne-okno-odczytu-artefaktu-nie-z] the default window has no frontmatter and starts on the line after the closing fence', () => {
      const file = ['---', 'title: Brief', 'status: draft', '---', '', '# Title', 'prose'].join('\n');
      const out = readArtifact(file, {}, { kind: 'brief', path: 'b.md' });

      expect(out.truncated).toBe(false);
      expect(out.truncationHint).toBeUndefined();
      expect(out.outline).toBeUndefined();
      expect(out.windows).toHaveLength(1);
      const [win] = out.windows!;
      expect(win!.range).toEqual({ start: 5, end: 7 });
      expect(win!.content).toBe('\n# Title\nprose');
      expect(win!.content).not.toContain('title: Brief');
      expect(win!.content).not.toContain('---');

      expect(out.header).toEqual({
        path: 'b.md',
        hash: createHash('sha256').update(file, 'utf-8').digest('hex'),
        frontmatter: { title: 'Brief', status: 'draft' },
        lines: 7,
        chars: file.length,
      });
    });

    it('a file without frontmatter has its default window start at line 1', () => {
      const plain = ['# Title', 'a', 'b'].join('\n');
      const out = readArtifact(plain, {}, { kind: 'plan', path: 'p.md' });
      expect(out.windows).toEqual([{ range: { start: 1, end: 3 }, content: plain }]);
      expect(out.header.frontmatter).toEqual({});
      expect(out.truncated).toBe(false);
    });

    it('[ac:ac-odczyt-artefaktu-bez-parametrow-gdy-a] a read without parameters that fits the budget returns the whole body in one window and no outline', () => {
      const body = ['# Title', '', '## Part A', 'alpha', '', '## Part B', 'beta'];
      const file = ['---', 'title: Brief', '---', ...body].join('\n');
      const ctx = { kind: 'brief' as const, path: 'b.md', budgetChars: 2_000 };
      const out = readArtifact(file, {}, ctx);

      expect(artifactResponseChars(out)).toBeLessThanOrEqual(2_000);
      expect(out.truncated).toBe(false);
      expect(out.truncationHint).toBeUndefined();
      expect('outline' in out).toBe(false);
      expect(out.windows).toEqual([{ range: { start: 4, end: 10 }, content: body.join('\n') }]);
    });

    it('[ac:ac-odczyt-artefaktu-bez-parametrow-gdy-a-2] a read without parameters over the budget returns the header, the outline and the window cut on a full line, truncated', () => {
      // K3. The ladder is header → outline → windows (M36 `wdrh3hm0`): the
      // outline comes with the cut (M36 `1qphdsdz`), the window keeps its range
      // and is cut on a full line, and the hint reads on from the next line.
      const body = [
        '<!-- anchor: planaaaa -->',
        '# Plan',
        ...Array.from({ length: 30 }, (_, i) => `intro line ${i + 1}`),
        '## Part A',
        ...Array.from({ length: 30 }, (_, i) => `alpha line ${i + 1}`),
        '## Part B',
        ...Array.from({ length: 30 }, (_, i) => `beta line ${i + 1}`),
      ];
      const file = ['---', 'title: Plan', '---', ...body].join('\n');
      const lines = file.split('\n');
      const ctx = { kind: 'plan' as const, path: 'p.md' };
      const stat = readArtifact(file, { stat: true }, ctx);
      // Room for the header, the outline and a few lines — not the whole body.
      const budgetChars = artifactResponseChars(stat) + 400;
      expect(artifactResponseChars(readArtifact(file, {}, ctx))).toBeGreaterThan(budgetChars);

      const out = readArtifact(file, {}, { ...ctx, budgetChars });
      expect(out.truncated).toBe(true);
      expect(artifactResponseChars(out)).toBeLessThanOrEqual(budgetChars);
      expect(out.header).toEqual(stat.header);
      expect(out.outline).toEqual(stat.outline);
      expect(out.outline![0]).toMatchObject({ heading: 'Plan', anchor: 'planaaaa', range: { start: 5, end: lines.length } });

      expect(out.windows).toHaveLength(1);
      const [win] = out.windows!;
      expect(win!.truncated).toBe(true);
      expect(win!.range).toEqual({ start: 4, end: lines.length });
      // Cut on a full line: the content is exactly the first k lines of the window.
      const kept = win!.content.split('\n').length;
      expect(kept).toBeGreaterThan(0);
      expect(kept).toBeLessThan(lines.length - 3);
      expect(win!.content).toBe(lines.slice(3, 3 + kept).join('\n'));
      expect(out.truncationHint).toContain(`range: { start: ${4 + kept}, end: ${lines.length} }`);

      // The rest channel spells the same read-on.
      const rest = readArtifact(file, {}, { ...ctx, budgetChars, channel: 'rest' });
      const restKept = rest.windows![0]!.content.split('\n').length;
      expect(rest.truncated).toBe(true);
      expect(rest.truncationHint).toContain(`?view=operation&range=${4 + restKept}-${lines.length}`);
    });

    it('[ac:ac-odczyt-artefaktu-z-lista-dwoch-rozlac] a list of two disjoint windows returns both windows, each with its own range, in line order', () => {
      const file = ['---', 'title: Brief', '---', ...Array.from({ length: 10 }, (_, i) => `body ${i + 1}`)].join('\n');
      const out = readArtifact(
        file,
        { range: [{ start: 10, end: 12 }, { start: 2, end: 5 }] },
        { kind: 'brief', path: 'b.md' },
      );

      expect(out.truncated).toBe(false);
      // Lines are the whole file's, frontmatter included, so line 2 is inside it.
      expect(out.windows).toEqual([
        { range: { start: 2, end: 5 }, content: 'title: Brief\n---\nbody 1\nbody 2' },
        { range: { start: 10, end: 12 }, content: 'body 7\nbody 8\nbody 9' },
      ]);
    });

    it('[ac:ac-odczyt-artefaktu-z-nachodzacymi-na-si] overlapping windows come back merged into one window', () => {
      const out = readArtifact(
        FILE,
        { range: [{ start: 4, end: 7 }, { start: 2, end: 5 }] },
        { kind: 'plan', path: 'p.md' },
      );
      expect(out.windows).toEqual([
        { range: { start: 2, end: 7 }, content: 'line 2\nline 3\nline 4\nline 5\nline 6\nline 7' },
      ]);
    });

    it('adjacent windows (end + 1 = next start) are merged too, so no line is returned twice', () => {
      const out = readArtifact(
        FILE,
        { range: [{ start: 5, end: 6 }, { start: 2, end: 4 }, { start: 3, end: 3 }] },
        { kind: 'plan', path: 'p.md' },
      );
      expect(out.windows).toEqual([
        { range: { start: 2, end: 6 }, content: 'line 2\nline 3\nline 4\nline 5\nline 6' },
      ]);
    });

    it('range takes a single window too, and an end past the end of the file is clamped to the last line', () => {
      const out = readArtifact(FILE, { range: { start: 8, end: 500 } }, { kind: 'plan', path: 'p.md' });
      expect(out.windows).toEqual([{ range: { start: 8, end: 10 }, content: 'line 8\nline 9\nline 10' }]);
    });

    it('range takes 1 to MAX_ANCHORS_PER_CALL windows', () => {
      const ctx = { kind: 'plan' as const, path: 'p.md' };
      expect(() => readArtifact(FILE, { range: [] }, ctx)).toThrowError(
        expect.objectContaining({ code: 'INVALID_ARGUMENT' }),
      );
      const many = Array.from({ length: MAX_ANCHORS_PER_CALL + 1 }, () => ({ start: 1, end: 1 }));
      expect(() => readArtifact(FILE, { range: many }, ctx)).toThrowError(
        expect.objectContaining({ code: 'INVALID_ARGUMENT', message: expect.stringContaining(String(MAX_ANCHORS_PER_CALL)) }),
      );
    });

    /** Catch the refusal `readArtifact` throws, so its message and hint can be read. */
    function refusal(fn: () => unknown): DomainError {
      try {
        fn();
      } catch (err) {
        expect(err).toBeInstanceOf(DomainError);
        return err as DomainError;
      }
      throw new Error('expected a refusal');
    }

    it('[ac:ac-odczyt-artefaktu-z-oknem-zaczynajacym] a window starting past the end of the file is INVALID_ARGUMENT stating the line count, with a hint in the channel spelling', () => {
      const tool = refusal(() => readArtifact(FILE, { range: { start: 11, end: 20 } }, { kind: 'brief', path: 'b.md' }));
      expect(tool.code).toBe('INVALID_ARGUMENT');
      expect(tool.message).toContain('10 lines');
      expect(tool.hint).toContain('range: { start: 1, end: 10 }');

      // One window past the end refuses the whole list, not just that window.
      const rest = refusal(() =>
        readArtifact(FILE, { range: [{ start: 1, end: 2 }, { start: 40, end: 41 }] }, { kind: 'brief', path: 'b.md', channel: 'rest' }),
      );
      expect(rest.code).toBe('INVALID_ARGUMENT');
      expect(rest.message).toContain('10 lines');
      expect(rest.hint).toContain('?view=operation&range=1-10');
    });

    it('a structurally invalid window (non-integer, start < 1, end < start) is INVALID_ARGUMENT stating the size', () => {
      const ctx = { kind: 'plan' as const, path: 'p.md' };
      for (const range of [{ start: 1.5, end: 3 }, { start: 0, end: 3 }, { start: 5, end: 2 }]) {
        const err = refusal(() => readArtifact(FILE, { range }, ctx));
        expect(err.code).toBe('INVALID_ARGUMENT');
        expect(err.message).toContain('10 lines');
        expect(err.hint).toContain('range: { start: 1, end: 10 }');
      }
      const rest = refusal(() => readArtifact(FILE, { range: { start: 5, end: 2 } }, { ...ctx, channel: 'rest' }));
      expect(rest.hint).toContain('?view=operation&range=1-10');
    });

    it('an empty window list is INVALID_ARGUMENT naming the limit', () => {
      const err = refusal(() => readArtifact(FILE, { range: [] }, { kind: 'plan', path: 'p.md' }));
      expect(err.code).toBe('INVALID_ARGUMENT');
      expect(err.message).toContain(`1 to ${MAX_ANCHORS_PER_CALL}`);
    });

    it('a list longer than MAX_ANCHORS_PER_CALL is INVALID_ARGUMENT whose hint is the first allowed windows in the channel spelling', () => {
      const many = Array.from({ length: MAX_ANCHORS_PER_CALL + 1 }, (_, i) => ({ start: i + 1, end: i + 1 }));
      const tool = refusal(() => readArtifact(FILE, { range: many }, { kind: 'plan', path: 'p.md' }));
      expect(tool.code).toBe('INVALID_ARGUMENT');
      expect(tool.message).toContain(String(MAX_ANCHORS_PER_CALL));
      expect(tool.hint).toContain('range: [{ start: 1, end: 1 }, { start: 2, end: 2 }');

      const rest = refusal(() => readArtifact(FILE, { range: many }, { kind: 'plan', path: 'p.md', channel: 'rest' }));
      expect(rest.hint).toContain('?view=operation&range=1-1,2-2');
    });

    it("an offset outside the window's first line is INVALID_ARGUMENT stating the line's length", () => {
      // Line 3 is `line 3`: 6 characters, so offsets 0…5 are on it.
      const ctx = { kind: 'patch' as const, path: 'x.md' };
      for (const offset of [6, 100, -1, 1.5]) {
        const err = refusal(() => readArtifact(FILE, { range: { start: 3, end: 4, offset } }, ctx));
        expect(err.code).toBe('INVALID_ARGUMENT');
        expect(err.message).toContain('6 characters');
        expect(err.hint).toContain('range: { start: 3, end: 4, offset: 0 }');
      }
      const rest = refusal(() => readArtifact(FILE, { range: { start: 3, end: 4, offset: 6 } }, { ...ctx, channel: 'rest' }));
      expect(rest.hint).toContain('?view=operation&range=3:0-4');
      // Offset 0 is the line start: no refusal.
      expect(readArtifact(FILE, { range: { start: 3, end: 4, offset: 0 } }, ctx).windows).toEqual([
        { range: { start: 3, end: 4 }, content: 'line 3\nline 4' },
      ]);
    });

    it('a window with an offset starts its content at that character of its first line', () => {
      const ctx = { kind: 'patch' as const, path: 'x.md' };
      expect(readArtifact(FILE, { range: { start: 3, end: 4, offset: 2 } }, ctx).windows).toEqual([
        { range: { start: 3, end: 4, offset: 2 }, content: 'ne 3\nline 4' },
      ]);
      // A window merged into one starting on the same line from its start
      // loses nothing of that line.
      expect(readArtifact(FILE, { range: [{ start: 3, end: 3, offset: 2 }, { start: 3, end: 4 }] }, ctx).windows).toEqual([
        { range: { start: 3, end: 4 }, content: 'line 3\nline 4' },
      ]);
    });

    it('[ac:ac-linia-artefaktu-dluzsza-niz-budzet-od] a line longer than the budget comes back as a character prefix, read on through offset to its end', () => {
      // K9 (M36 `9ughe5kw`, `wdrh3hm0`): a cut on a full line would return
      // nothing of a line longer than the budget, so the first window is cut
      // through the line itself and the hint goes on from the next character.
      const long = Array.from({ length: 300 }, (_, i) => `cell${i}|`).join('');
      const file = ['# Doc', long, 'tail'].join('\n');
      const base = { kind: 'brief' as const, path: 'b.md' };
      const budgetChars = artifactResponseChars(readArtifact(file, { range: { start: 3, end: 3 } }, base)) + 300;
      expect(long.length).toBeGreaterThan(budgetChars);

      for (const channel of ['tool', 'rest'] as const) {
        const ctx = { ...base, budgetChars, channel };
        const first = readArtifact(file, { range: { start: 2, end: 3 } }, ctx);
        expect(first.truncated).toBe(true);
        expect(artifactResponseChars(first)).toBeLessThanOrEqual(budgetChars);
        const [win] = first.windows!;
        expect(win!.range).toEqual({ start: 2, end: 3 });
        expect(win!.truncated).toBe(true);
        expect(win!.content.length).toBeGreaterThan(0);
        expect(long.startsWith(win!.content)).toBe(true);
        const at = win!.content.length;
        expect(first.truncationHint).toContain(
          channel === 'rest' ? `?view=operation&range=2:${at}-3` : `range: { start: 2, end: 3, offset: ${at} }`,
        );
      }

      // Following the hints reads the long line and the rest of the window to
      // the end, each call within the budget.
      const ctx = { ...base, budgetChars };
      let read = '';
      let range: { start: number; end: number; offset?: number } = { start: 2, end: 3 };
      for (let call = 0; call < 100; call++) {
        const out = readArtifact(file, { range }, ctx);
        expect(artifactResponseChars(out)).toBeLessThanOrEqual(budgetChars);
        const [w] = out.windows!;
        expect(w!.content.length).toBeGreaterThan(0);
        read += w!.range.offset ? w!.content : `${read.length > 0 ? '\n' : ''}${w!.content}`;
        if (!out.truncated) break;
        const m = /range: \{ start: (\d+), end: (\d+)(?:, offset: (\d+))? \}/.exec(out.truncationHint!);
        expect(m).not.toBeNull();
        range = { start: Number(m![1]), end: Number(m![2]), ...(m![3] ? { offset: Number(m![3]) } : {}) };
      }
      expect(read).toBe(`${long}\ntail`);
    });

    it('[ac:ac-przy-linii-artefaktu-dluzszej-niz-bud] at a line longer than the budget truncationHint points at the same line with offset, and following it reads the line to its end, in both channels', () => {
      // K10 (M36 `9ughe5kw`, `wdrh3hm0`): the hint of a character prefix is the
      // SAME line with `offset` = the position after the returned prefix — tool
      // `range: { start: n, end, offset }`, rest `range=<n>:<offset>-<end>`.
      const long = Array.from({ length: 400 }, (_, i) => `col${i};`).join('');
      const file = ['---', 'title: x', '---', '# Doc', long, 'after 1', 'after 2'].join('\n');
      const base = { kind: 'plan' as const, path: 'p.md' };
      const budgetChars = artifactResponseChars(readArtifact(file, { range: { start: 6, end: 7 } }, base)) + 250;
      expect(long.length).toBeGreaterThan(budgetChars);

      const parse = (channel: 'tool' | 'rest', hint: string): { start: number; end: number; offset?: number } | null => {
        const m =
          channel === 'rest'
            ? /range=(\d+)(?::(\d+))?-(\d+)/.exec(hint)
            : /range: \[?\{ start: (\d+), end: (\d+)(?:, offset: (\d+))? \}/.exec(hint);
        if (!m) return null;
        const [start, offset, end] = channel === 'rest' ? [m[1], m[2], m[3]] : [m[1], m[3], m[2]];
        return { start: Number(start), end: Number(end), ...(offset ? { offset: Number(offset) } : {}) };
      };

      for (const channel of ['tool', 'rest'] as const) {
        const ctx = { ...base, budgetChars, channel };
        let range: { start: number; end: number; offset?: number } = { start: 5, end: 7 };
        let read = '';
        let sameLineHints = 0;
        for (let call = 0; call < 100; call++) {
          const out = readArtifact(file, { range }, ctx);
          expect(artifactResponseChars(out)).toBeLessThanOrEqual(budgetChars);
          const [w] = out.windows!;
          expect(w!.range).toEqual(range);
          expect(w!.content.length).toBeGreaterThan(0);
          read += w!.range.offset ? w!.content : `${read.length > 0 ? '\n' : ''}${w!.content}`;
          if (!out.truncated) break;
          const next = parse(channel, out.truncationHint!);
          expect(next).not.toBeNull();
          if (w!.range.start === 5 && read.length < long.length) {
            // A character prefix of the long line: the hint is the SAME line,
            // from the character after everything returned so far.
            expect(w!.content).not.toContain('\n');
            expect(next).toEqual({ start: 5, end: 7, offset: read.length });
            expect(out.truncationHint).toContain(
              channel === 'rest'
                ? `?view=operation&range=5:${read.length}-7`
                : `range: { start: 5, end: 7, offset: ${read.length} }`,
            );
            sameLineHints++;
          }
          range = next!;
        }
        // The line needed several calls, each pointing back at it with offset,
        // and following the hints read it — and the window — to the end.
        expect(sameLineHints).toBeGreaterThan(1);
        expect(read).toBe(`${long}\nafter 1\nafter 2`);
      }
    });

    it('[ac:ac-odczyt-artefaktu-z-hash-niezgodnym-z] a hash that does not match the current content is refused with CONTENT_CHANGED carrying the current hash', () => {
      const current = createHash('sha256').update(FILE, 'utf-8').digest('hex');
      const stale = createHash('sha256').update(`${FILE}\nedited`, 'utf-8').digest('hex');
      const ctx = { kind: 'plan' as const, path: 'p.md' };

      const tool = refusal(() => readArtifact(FILE, { hash: stale }, ctx));
      expect(tool.code).toBe('CONTENT_CHANGED');
      expect(tool.message).toContain(current);
      expect(tool.hint).toContain('stat: true');

      // Checked before any view: even a window past the end is refused as a
      // version mismatch, not as INVALID_ARGUMENT.
      const first = refusal(() => readArtifact(FILE, { hash: stale, range: { start: 500, end: 600 } }, ctx));
      expect(first.code).toBe('CONTENT_CHANGED');

      const rest = refusal(() => readArtifact(FILE, { hash: stale }, { ...ctx, channel: 'rest' }));
      expect(rest.code).toBe('CONTENT_CHANGED');
      expect(rest.hint).toContain('?view=operation&stat=true');

      // CONTENT_CHANGED is a code of the family, not of a kind.
      expect(ARTIFACT_FAMILY_ERROR_CODES).toContain('CONTENT_CHANGED');
    });

    it('a matching hash does not change the response', () => {
      const file = ['---', 'title: Brief', '---', '# Title', 'prose'].join('\n');
      const ctx = { kind: 'brief' as const, path: 'b.md' };
      const hash = createHash('sha256').update(file, 'utf-8').digest('hex');
      expect(readArtifact(file, { hash }, ctx)).toEqual(readArtifact(file, {}, ctx));
      expect(readArtifact(file, { hash, range: { start: 4, end: 5 } }, ctx)).toEqual(
        readArtifact(file, { range: { start: 4, end: 5 } }, ctx),
      );
    });

    it('[ac:ac-odczyt-artefaktu-ze-stat-true-zwraca] stat: true returns the outline tree from the section parser, and no windows', () => {
      const file = [
        '---',
        'title: Plan',
        '---',
        '# Plan',
        'intro',
        '<!-- anchor: partaaaa -->',
        '## Part A',
        'alpha',
        '### Sub',
        'deep',
        '## Part B',
        'beta',
      ].join('\n');
      const lines = file.split('\n');
      const chars = (start: number, end: number) => lines.slice(start - 1, end).join('\n').length;
      const out = readArtifact(file, { stat: true }, { kind: 'plan', path: 'p.md' });

      expect('windows' in out).toBe(false);
      expect(out.truncated).toBe(false);
      expect(out.header.frontmatter).toEqual({ title: 'Plan' });
      expect(out.outline).toEqual([
        {
          level: 1,
          heading: 'Plan',
          range: { start: 4, end: 12 },
          chars: chars(4, 12),
          children: [
            {
              level: 2,
              heading: 'Part A',
              anchor: 'partaaaa',
              range: { start: 7, end: 10 },
              chars: chars(7, 10),
              children: [{ level: 3, heading: 'Sub', range: { start: 9, end: 10 }, chars: chars(9, 10), children: [] }],
            },
            { level: 2, heading: 'Part B', range: { start: 11, end: 12 }, chars: chars(11, 12), children: [] },
          ],
        },
      ]);
      // A heading without an anchor carries no `anchor` key at all.
      expect('anchor' in out.outline![0]!).toBe(false);
    });

    it('stat: true counts the frontmatter as frontmatter, not as headings or a thematic break, and skips `##` inside code blocks', () => {
      const file = ['---', 'title: x', '---', '## Real', '```', '## not a heading', '```', 'tail'].join('\n');
      const out = readArtifact(file, { stat: true }, { kind: 'brief', path: 'b.md' });
      expect(out.outline!.map((e) => e.heading)).toEqual(['Real']);
      expect(out.outline![0]!.range).toEqual({ start: 4, end: 8 });
      // A file without headings has an empty outline, still without windows.
      const plain = readArtifact('just prose', { stat: true }, { kind: 'brief', path: 'b.md' });
      expect(plain.outline).toEqual([]);
      expect('windows' in plain).toBe(false);
    });

    it('[ac:ac-outline-odczytu-artefaktu-nie-zawiera] outline carries no `## …` line standing inside a code block — the exclusions are the section parser\'s, not a scanner of its own', () => {
      // K14. Backtick and tilde fences, an anchor-shaped line inside a fence
      // (M06 `g4twlf9n`: it is not an anchor) and a fence nested under a real
      // section: none of the lines inside them becomes an outline entry, and the
      // real sections' ranges still run over the fenced lines.
      const file = [
        '---',
        'kind: brief',
        '---',
        '# Brief',
        '```md',
        '## Fake in backticks',
        '```',
        '<!-- anchor: realaaaa -->',
        '## Real',
        'text',
        '~~~',
        '<!-- anchor: fakeaaaa -->',
        '## Fake in tildes',
        '### Fake deeper',
        '~~~',
        '## Last',
        'end',
      ].join('\n');
      const flatten = (entries: NonNullable<ReturnType<typeof readArtifact>['outline']>): string[] =>
        entries.flatMap((e) => [e.heading, ...flatten(e.children)]);

      const out = readArtifact(file, { stat: true }, { kind: 'brief', path: 'b.md' });
      expect(flatten(out.outline!)).toEqual(['Brief', 'Real', 'Last']);
      const [brief] = out.outline!;
      expect(brief!.range).toEqual({ start: 4, end: 17 });
      expect(brief!.children.map((c) => ({ heading: c.heading, anchor: c.anchor, range: c.range }))).toEqual([
        { heading: 'Real', anchor: 'realaaaa', range: { start: 9, end: 15 } },
        { heading: 'Last', anchor: undefined, range: { start: 16, end: 17 } },
      ]);
      // The anchor-shaped line inside the tilde fence lends its anchor to nothing.
      expect(JSON.stringify(out.outline)).not.toContain('fakeaaaa');
    });

    it('[ac:ac-pozycja-outline-odczytu-artefaktu-nie] an outline entry carries `anchor` exactly when its heading has an anchor, and no `anchor` key otherwise', () => {
      // K15. The anchor comes from the section parser: the canonical anchor line
      // right before the heading, also for the first heading after the
      // frontmatter (M06 `wwnud9yz`). A heading without one has no key, not null.
      const file = [
        '---',
        'kind: plan',
        '---',
        '<!-- anchor: topaaaaa -->',
        '# Plan',
        'intro',
        '## Bare',
        'no anchor here',
        '<!-- anchor: deepaaaa -->',
        '### Anchored child',
        'text',
        '<!-- anchor: sibaaaaa -->',
        '## Anchored sibling',
        'end',
      ].join('\n');
      const out = readArtifact(file, { stat: true }, { kind: 'plan', path: 'p.md' });

      const [plan] = out.outline!;
      expect(plan!.heading).toBe('Plan');
      expect(plan!.anchor).toBe('topaaaaa');
      const [bare, sibling] = plan!.children;
      expect(bare!.heading).toBe('Bare');
      expect('anchor' in bare!).toBe(false);
      expect(Object.keys(bare!)).not.toContain('anchor');
      expect(bare!.children[0]).toMatchObject({ heading: 'Anchored child', anchor: 'deepaaaa' });
      expect(sibling).toMatchObject({ heading: 'Anchored sibling', anchor: 'sibaaaaa', range: { start: 13, end: 14 } });

      // A file whose headings have no anchors at all: no entry carries the key,
      // not even as null.
      const plain = readArtifact('# A\nx\n## B\ny', { stat: true }, { kind: 'brief', path: 'b.md' });
      expect(JSON.stringify(plain.outline)).not.toContain('anchor');
      expect(plain.outline!.map((e) => 'anchor' in e)).toEqual([false]);
      expect('anchor' in plain.outline![0]!.children[0]!).toBe(false);
    });

    it('[ac:ac-odczyt-artefaktu-ze-stat-true-i-range] stat: true with range returns the outline of only the sections whose heading lies in the range', () => {
      // K12. `range` is a scope and narrows every view (M36 `9ughe5kw`). A
      // section is in scope when its heading line lies in one of the merged
      // windows; an entry whose parent is out of scope becomes a root.
      const file = [
        '---', //  1
        'title: Plan', //  2
        '---', //  3
        '# Plan', //  4
        'intro', //  5
        '## Part A', //  6
        'alpha', //  7
        '### Sub A', //  8
        'deep', //  9
        '## Part B', // 10
        'beta', // 11
        '### Sub B', // 12
        'deeper', // 13
        '## Part C', // 14
        'gamma', // 15
      ].join('\n');
      const ctx = { kind: 'plan' as const, path: 'p.md' };
      const shape = (entries: NonNullable<ReturnType<typeof readArtifact>['outline']>): unknown[] =>
        entries.map((e) => ({ heading: e.heading, range: e.range, children: shape(e.children) }));

      // A window over Part A's subtree: Part A is a root (its parent # Plan is
      // out of scope), Sub A stays its child; nothing outside the window.
      const a = readArtifact(file, { stat: true, range: { start: 6, end: 9 } }, ctx);
      expect('windows' in a).toBe(false);
      expect(a.truncated).toBe(false);
      expect(shape(a.outline!)).toEqual([
        {
          heading: 'Part A',
          range: { start: 6, end: 9 },
          children: [{ heading: 'Sub A', range: { start: 8, end: 9 }, children: [] }],
        },
      ]);

      // Two disjoint windows: only headings inside them; Sub B's parent (Part B,
      // line 10) is out of scope, so Sub B is a root next to Part C.
      const two = readArtifact(file, { stat: true, range: [{ start: 14, end: 15 }, { start: 11, end: 12 }] }, ctx);
      expect(shape(two.outline!)).toEqual([
        { heading: 'Sub B', range: { start: 12, end: 13 }, children: [] },
        { heading: 'Part C', range: { start: 14, end: 15 }, children: [] },
      ]);

      // Entries keep their full subtree range even when the window ends earlier.
      const head = readArtifact(file, { stat: true, range: { start: 4, end: 6 } }, ctx);
      expect(shape(head.outline!)).toEqual([
        {
          heading: 'Plan',
          range: { start: 4, end: 15 },
          children: [{ heading: 'Part A', range: { start: 6, end: 9 }, children: [] }],
        },
      ]);

      // A window without headings gives an empty outline.
      expect(readArtifact(file, { stat: true, range: { start: 1, end: 3 } }, ctx).outline).toEqual([]);
      // The range is still validated: a window past the end is refused.
      expect(refusal(() => readArtifact(file, { stat: true, range: { start: 99, end: 120 } }, ctx)).code).toBe(
        'INVALID_ARGUMENT',
      );
    });

    it('[ac:ac-odczyt-artefaktu-ze-stat-true-razem-z] stat: true together with regex is INVALID_ARGUMENT naming both parameters; so are stat + query and query + regex', () => {
      // K13. The view is one (M36 `9ughe5kw`): content, outline or hits.
      const file = ['---', 'title: Plan', '---', '# Plan', 'alpha', '## Part', 'beta'].join('\n');
      const ctx = { kind: 'plan' as const, path: 'p.md' };

      const withRegex = refusal(() => readArtifact(file, { stat: true, regex: 'al.ha' }, ctx));
      expect(withRegex.code).toBe('INVALID_ARGUMENT');
      expect(withRegex.message).toContain('stat');
      expect(withRegex.message).toContain('regex');
      expect(withRegex.hint).toContain('stat: true');

      const withQuery = refusal(() => readArtifact(file, { stat: true, query: 'alpha' }, ctx));
      expect(withQuery.code).toBe('INVALID_ARGUMENT');
      expect(withQuery.message).toContain('stat');
      expect(withQuery.message).toContain('query');

      // query and regex at once are refused too, as in the search dialect.
      const both = refusal(() => readArtifact(file, { query: 'alpha', regex: 'al.ha' }, ctx));
      expect(both.code).toBe('INVALID_ARGUMENT');
      expect(both.message).toMatch(/query or regex, not both/);

      // Validated before any view is built: even a window past the end is
      // refused for the views, not for the range.
      const first = refusal(() => readArtifact(file, { stat: true, regex: 'x', range: { start: 99, end: 120 } }, ctx));
      expect(first.message).toContain('regex');

      const rest = refusal(() => readArtifact(file, { stat: true, regex: 'x' }, { ...ctx, channel: 'rest' }));
      expect(rest.code).toBe('INVALID_ARGUMENT');
      expect(rest.hint).toContain('?view=operation&stat=true');
    });

    it('[ac:ac-odczyt-artefaktu-z-oknem-rownym-outli] a window equal to outline[i].range returns exactly that section, from its heading to the end of its subtree', () => {
      // K4. The outline and the windows count lines the same way — over the
      // whole file, frontmatter included — so a range taken from `stat` is a
      // ready window: one window, the same range, the section's own lines.
      const file = [
        '---', //  1
        'title: Plan', //  2
        'status: draft', //  3
        '---', //  4
        '', //  5
        '<!-- anchor: planaaaa -->', //  6
        '# Plan', //  7
        'intro', //  8
        '## Part A', //  9
        'alpha', // 10
        '```', // 11
        '## not a heading', // 12
        '```', // 13
        '### Sub A', // 14
        'deep', // 15
        '', // 16
        '<!-- anchor: partbbbb -->', // 17
        '## Part B', // 18
        'beta', // 19
        '', // 20
      ].join('\n');
      const ctx = { kind: 'plan' as const, path: 'p.md' };
      const hash = createHash('sha256').update(file, 'utf-8').digest('hex');
      const stat = readArtifact(file, { stat: true }, ctx);
      const flatten = (entries: NonNullable<ReturnType<typeof readArtifact>['outline']>): typeof entries =>
        entries.flatMap((e) => [e, ...flatten(e.children)]);
      const entries = flatten(stat.outline!);
      expect(entries.map((e) => [e.heading, e.range])).toEqual([
        ['Plan', { start: 7, end: 20 }],
        // A subtree ends before the next sibling's anchor block (M06), so the
        // anchor line 17 belongs to Part B's block, not to Part A's range.
        ['Part A', { start: 9, end: 16 }],
        ['Sub A', { start: 14, end: 16 }],
        ['Part B', { start: 18, end: 20 }],
      ]);

      for (const entry of entries) {
        const out = readArtifact(file, { range: entry.range, hash }, ctx);
        expect(out.truncated).toBe(false);
        expect(out.windows).toHaveLength(1);
        const [win] = out.windows!;
        expect(win!.range).toEqual(entry.range);
        // The window starts on the heading itself, not on a frontmatter-shifted line.
        expect(win!.content.split('\n')[0]).toBe(`${'#'.repeat(entry.level)} ${entry.heading}`);
        // `chars` in the outline is the length of exactly this content.
        expect(win!.content.length).toBe(entry.chars);
      }

      // Spelled out once: Part A's window is its heading through the end of its
      // subtree, the fenced `##` and its child included.
      const partA = readArtifact(file, { range: entries[1]!.range }, ctx);
      expect(partA.windows).toEqual([
        {
          range: { start: 9, end: 16 },
          content: ['## Part A', 'alpha', '```', '## not a heading', '```', '### Sub A', 'deep', ''].join('\n'),
        },
      ]);
      const partB = readArtifact(file, { range: entries[3]!.range }, ctx);
      expect(partB.windows).toEqual([{ range: { start: 18, end: 20 }, content: '## Part B\nbeta\n' }]);
    });

    it('[ac:ac-trafienie-regex-w-odczycie-artefaktu] a regex hit carries section.range of the section it lies in', () => {
      // K16. hits[] { line, headingPath, fragment, section: { range, anchor? } }:
      // `section` is the nearest outline section containing the line, so its
      // range is the same as that section's `outline[i].range`.
      const file = [
        '---', //  1
        'title: Plan', //  2
        '---', //  3
        'preamble TODO', //  4
        '<!-- anchor: planaaaa -->', //  5
        '# Plan', //  6
        'intro todo', //  7
        '## Part A', //  8
        'alpha TODO one', //  9
        '```', // 10
        '## TODO not a heading', // 11
        '```', // 12
        '<!-- anchor: subaaaaa -->', // 13
        '### Sub A TODO', // 14
        'deep', // 15
        '## Part B', // 16
        'beta', // 17
      ].join('\n');
      const ctx = { kind: 'plan' as const, path: 'p.md' };
      const out = readArtifact(file, { regex: 'todo\\b' }, ctx);
      expect(out.truncated).toBe(false);
      expect('windows' in out).toBe(false);
      expect(out.hits!.map((h) => [h.line, h.section, h.headingPath])).toEqual([
        [4, { range: { start: 4, end: 5 } }, []],
        [7, { range: { start: 6, end: 17 }, anchor: 'planaaaa' }, ['Plan']],
        [9, { range: { start: 8, end: 15 } }, ['Plan', 'Part A']],
        // A `##` line inside a code block is no heading: the hit stays in Part A.
        [11, { range: { start: 8, end: 15 } }, ['Plan', 'Part A']],
        // A child's heading line belongs to the child, not to the parent.
        [14, { range: { start: 14, end: 15 }, anchor: 'subaaaaa' }, ['Plan', 'Part A', 'Sub A TODO']],
      ]);
      // The section range is the outline's range of the same section.
      const outline = readArtifact(file, { stat: true }, ctx).outline!;
      const partA = outline[0]!.children[0]!;
      expect(out.hits![2]!.section.range).toEqual(partA.range);
      // ...and a ready window: reading it returns the section with the hit.
      const read = readArtifact(file, { range: out.hits![2]!.section.range }, ctx);
      expect(read.windows![0]!.content).toContain('alpha TODO one');

      // query is a case-insensitive substring, also inside a word.
      const q = readArtifact(file, { query: 'ALPH' }, ctx);
      expect(q.hits!.map((h) => h.line)).toEqual([9]);
      expect(q.hits![0]!.fragment).toBe('alpha TODO one');

      // The range narrows the hits.
      const narrowed = readArtifact(file, { regex: 'todo', range: { start: 8, end: 12 } }, ctx);
      expect(narrowed.hits!.map((h) => h.line)).toEqual([9, 11]);
    });

    it('[ac:ac-odczyt-artefaktu-z-regex-i-range-nie] regex with range returns no hit from outside the range — only the lines of the merged windows are searched', () => {
      // K17. M36 `9ughe5kw`: `range` is a scope that narrows every view, the
      // hits view included. The pattern matches lines both inside and outside
      // the range; only those inside come back, each once, in line order.
      const file = [
        '---', //  1
        'title: Brief TODO', //  2
        '---', //  3
        '# Brief', //  4
        'TODO one', //  5
        'plain', //  6
        'TODO two', //  7
        '## Part A', //  8
        'TODO three', //  9
        'plain', // 10
        'TODO four', // 11
        '## Part B', // 12
        'TODO five', // 13
        'TODO six', // 14
      ].join('\n');
      const ctx = { kind: 'brief' as const, path: 'b.md' };
      const everywhere = readArtifact(file, { regex: 'todo' }, ctx);
      expect(everywhere.hits!.map((h) => h.line)).toEqual([2, 5, 7, 9, 11, 13, 14]);

      // One window: hits on both sides of it stay out.
      const one = readArtifact(file, { regex: 'todo', range: { start: 6, end: 10 } }, ctx);
      expect(one.hits!.map((h) => h.line)).toEqual([7, 9]);
      expect(one.truncated).toBe(false);

      // Overlapping, adjacent and disjoint windows: searched as the merged
      // windows, so a line in an overlap is not reported twice, and the gap
      // between disjoint windows yields nothing.
      const many = readArtifact(
        file,
        { regex: 'todo', range: [{ start: 13, end: 13 }, { start: 5, end: 6 }, { start: 4, end: 5 }, { start: 7, end: 7 }] },
        ctx,
      );
      expect(many.hits!.map((h) => h.line)).toEqual([5, 7, 13]);
      for (const hit of many.hits!) {
        expect((hit.line >= 4 && hit.line <= 7) || hit.line === 13).toBe(true);
      }

      // A range with no matching line returns an empty list, not hits from elsewhere.
      const none = readArtifact(file, { regex: 'todo', range: { start: 10, end: 10 } }, ctx);
      expect(none.hits).toEqual([]);
      expect(none.truncated).toBe(false);

      // query is narrowed the same way.
      const q = readArtifact(file, { query: 'todo', range: { start: 12, end: 14 } }, ctx);
      expect(q.hits!.map((h) => h.line)).toEqual([13, 14]);
    });

    it('[ac:ac-ucieta-odpowiedz-odczytu-artefaktu-w] a truncated hits view gives the next offset in truncationHint, with the same pattern and range, in the channel spelling', () => {
      // K18. The hit list pages by limit/offset as in the core search; when more
      // hits remain — past the limit or cut by the budget — the response is
      // truncated and the hint carries the ready arguments of the next call.
      const file = ['# Doc', ...Array.from({ length: 12 }, (_, i) => `TODO item ${i + 1}`)].join('\n');
      const ctx = { kind: 'plan' as const, path: 'p.md' };

      // More hits than the limit.
      const first = readArtifact(file, { regex: 'todo', range: { start: 2, end: 9 }, limit: 3 }, ctx);
      expect(first.hits!.map((h) => h.line)).toEqual([2, 3, 4]);
      expect(first.truncated).toBe(true);
      expect(first.truncationHint).toContain('regex: "todo", range: { start: 2, end: 9 }, limit: 3, offset: 3');
      const second = readArtifact(file, { regex: 'todo', range: { start: 2, end: 9 }, limit: 3, offset: 3 }, ctx);
      expect(second.hits!.map((h) => h.line)).toEqual([5, 6, 7]);
      expect(second.truncationHint).toContain('offset: 6');
      const last = readArtifact(file, { regex: 'todo', range: { start: 2, end: 9 }, limit: 3, offset: 6 }, ctx);
      expect(last.hits!.map((h) => h.line)).toEqual([8, 9]);
      expect(last.truncated).toBe(false);
      expect(last.truncationHint).toBeUndefined();

      // query without range, rest spelling.
      const rest = readArtifact(file, { query: 'todo item', limit: 5 }, { ...ctx, channel: 'rest' });
      expect(rest.truncated).toBe(true);
      expect(rest.truncationHint).toContain('?view=operation&query=todo%20item&limit=5&offset=5');
      const restRange = readArtifact(file, { regex: 'todo', range: [{ start: 2, end: 4 }, { start: 8, end: 13 }], limit: 2 }, { ...ctx, channel: 'rest' });
      expect(restRange.truncationHint).toContain('?view=operation&regex=todo&range=2-4,8-13&limit=2&offset=2');

      // The budget cuts the list: fewer hits than the limit, and the hint's
      // offset follows the last hit returned, so the list reads on to its end.
      const budgetCtx = { ...ctx, budgetChars: 1_000 };
      const lines: number[] = [];
      let offset = 0;
      for (let round = 0; round < 20; round++) {
        const out = readArtifact(file, { regex: 'todo', offset }, budgetCtx);
        expect(out.hits!.length).toBeGreaterThan(0);
        lines.push(...out.hits!.map((h) => h.line));
        if (!out.truncated) break;
        expect(out.hits!.length).toBeLessThan(12 - offset);
        expect(artifactResponseChars(out)).toBeLessThanOrEqual(1_000);
        offset += out.hits!.length;
        expect(out.truncationHint).toContain(`regex: "todo", offset: ${offset}`);
      }
      expect(lines).toEqual(Array.from({ length: 12 }, (_, i) => i + 2));
    });

    describe('[ac:ac-odpowiedz-odczytu-artefaktu-ponad-bud] a response over the budget stays within it, except the header', () => {
      // K19 (M36 `wdrh3hm0`, M39 `b7dg3xq2`, `vqtf2exp`): every view degrades
      // header → outline → windows / hits, measured as serialized JSON; only
      // the header, the first position, is returned whole whatever its size.
      const body: string[] = ['<!-- anchor: rootaaaa -->', '# Root'];
      for (let i = 1; i <= 40; i++) {
        body.push(`## Part ${i}`, ...Array.from({ length: 5 }, (_, j) => `TODO part ${i} line ${j + 1}`));
        body.push(`### Detail ${i}`, `detail ${i}`);
      }
      const file = ['---', 'title: Plan', '---', ...body].join('\n');
      const lineCount = file.split('\n').length;
      const ctx = { kind: 'plan' as const, path: 'p.md' };
      type Flat = { heading: string; parent: string; range: ArtifactRange };
      const flat = (o: ArtifactOutlineEntry[], parent = ''): Flat[] =>
        o.flatMap((e) => [{ heading: e.heading, parent, range: e.range }, ...flat(e.children, e.heading)]);
      const full = readArtifact(file, { stat: true }, ctx);
      const fullFlat = flat(full.outline!);
      const budgets = [800, 1_500, 3_000, 6_000];

      it('the outline view is cut to a prefix of the tree with parents, and the hint reads on with stat from the first omitted heading', () => {
        expect(artifactResponseChars(full)).toBeGreaterThan(1_500);
        const out = readArtifact(file, { stat: true }, { ...ctx, budgetChars: 1_500 });
        expect(out.truncated).toBe(true);
        expect(artifactResponseChars(out)).toBeLessThanOrEqual(1_500);
        expect(out.header).toEqual(full.header);
        expect('windows' in out).toBe(false);
        const kept = flat(out.outline!);
        expect(kept.length).toBeGreaterThan(0);
        expect(kept.length).toBeLessThan(fullFlat.length);
        // A prefix in document order, each entry under the same parent as in the whole tree.
        expect(kept).toEqual(fullFlat.slice(0, kept.length));
        const omitted = fullFlat[kept.length]!;
        expect(out.truncationHint).toContain(`stat: true, range: { start: ${omitted.range.start}, end: ${lineCount} }`);

        const rest = readArtifact(file, { stat: true }, { ...ctx, budgetChars: 1_500, channel: 'rest' });
        const restOmitted = fullFlat[flat(rest.outline!).length]!;
        expect(rest.truncationHint).toContain(`?view=operation&stat=true&range=${restOmitted.range.start}-${lineCount}`);

        // Following the hints reads the whole outline, every heading once.
        const seen: string[] = [];
        let range: ArtifactRange | undefined;
        for (let round = 0; round < 50; round++) {
          const page = readArtifact(file, range ? { stat: true, range } : { stat: true }, { ...ctx, budgetChars: 1_500 });
          expect(artifactResponseChars(page)).toBeLessThanOrEqual(1_500);
          seen.push(...flat(page.outline!).map((e) => e.heading));
          if (!page.truncated) break;
          const m = /stat: true, range: \{ start: (\d+), end: (\d+) \}/.exec(page.truncationHint!);
          range = { start: Number(m![1]), end: Number(m![2]) };
        }
        expect(seen).toEqual(fullFlat.map((e) => e.heading));
      });

      it('the content view, the outline cut included, stays within the budget and every window keeps its range', () => {
        for (const budgetChars of budgets) {
          const out = readArtifact(file, {}, { ...ctx, budgetChars });
          expect(out.truncated).toBe(true);
          expect(artifactResponseChars(out)).toBeLessThanOrEqual(budgetChars);
          expect(out.header).toEqual(full.header);
          expect(out.windows).toHaveLength(1);
          expect(out.windows![0]!.range).toEqual({ start: 4, end: lineCount });
          const kept = flat(out.outline!);
          expect(kept).toEqual(fullFlat.slice(0, kept.length));
        }
        // An outline larger than the budget: it is cut, no window carries content,
        // and the hint names both the window and the rest of the outline.
        const out = readArtifact(file, {}, { ...ctx, budgetChars: 1_500 });
        const kept = flat(out.outline!);
        expect(kept.length).toBeLessThan(fullFlat.length);
        expect(out.windows![0]).toEqual({ range: { start: 4, end: lineCount }, content: '', truncated: true });
        expect(out.truncationHint).toContain(`range: { start: 4, end: ${lineCount} }`);
        expect(out.truncationHint).toContain(`stat: true, range: { start: ${fullFlat[kept.length]!.range.start}, end: ${lineCount} }`);

        // Several windows: every one is returned, within the budget.
        const windows = [{ start: 5, end: 30 }, { start: 100, end: 140 }, { start: 200, end: 240 }];
        for (const budgetChars of budgets.slice(1)) {
          const many = readArtifact(file, { range: windows }, { ...ctx, budgetChars });
          expect(artifactResponseChars(many)).toBeLessThanOrEqual(budgetChars);
          expect(many.windows!.map((w) => w.range)).toEqual(windows);
        }
      });

      it('the hits view stays within the budget', () => {
        for (const budgetChars of budgets) {
          const out = readArtifact(file, { query: 'todo' }, { ...ctx, budgetChars });
          expect(out.truncated).toBe(true);
          expect(artifactResponseChars(out)).toBeLessThanOrEqual(budgetChars);
          expect(out.header).toEqual(full.header);
          expect(out.hits!.length).toBeGreaterThan(0);
        }
      });

      it('the header is returned whole even when it alone is over the budget; nothing else is added', () => {
        const big = ['---', `title: Plan`, `summary: ${'s'.repeat(3_000)}`, '---', ...body].join('\n');
        const budgetCtx = { ...ctx, budgetChars: 1_500 };
        const header = readArtifact(big, { stat: true }, ctx).header;
        const stat = readArtifact(big, { stat: true }, budgetCtx);
        expect(stat.header).toEqual(header);
        expect(stat.outline).toEqual([]);
        expect(stat.truncated).toBe(true);
        const content = readArtifact(big, {}, budgetCtx);
        expect(content.header).toEqual(header);
        expect(content.outline).toEqual([]);
        expect(content.windows).toEqual([{ range: { start: 5, end: big.split('\n').length }, content: '', truncated: true }]);
        const hits = readArtifact(big, { query: 'todo' }, budgetCtx);
        expect(hits.header).toEqual(header);
        expect(hits.hits).toEqual([]);
        expect(hits.truncated).toBe(true);
      });
    });

    it('[ac:ac-okno-odczytu-artefaktu-oddane-bez-tre] a window returned without content because of the budget keeps its range', () => {
      // K20 (M36 `wdrh3hm0`): the first window that does not fit is cut on a
      // full line; every later window keeps its `range`, loses its content and
      // is marked `truncated` — no window disappears from the response.
      const file = Array.from({ length: 60 }, (_, i) => `row ${i + 1} ${'x'.repeat(40)}`).join('\n');
      const lines = file.split('\n');
      const ctx = { kind: 'brief' as const, path: 'b.md' };
      const windows = [
        { start: 1, end: 10 },
        { start: 15, end: 24 },
        { start: 30, end: 39 },
        { start: 45, end: 54 },
      ];
      const budgetChars = artifactResponseChars(readArtifact(file, { range: windows[0]! }, ctx)) + 300;
      expect(artifactResponseChars(readArtifact(file, { range: windows }, ctx))).toBeGreaterThan(budgetChars);

      for (const channel of ['tool', 'rest'] as const) {
        const out = readArtifact(file, { range: windows }, { ...ctx, budgetChars, channel });
        expect(out.truncated).toBe(true);
        expect(artifactResponseChars(out)).toBeLessThanOrEqual(budgetChars);
        // Every window is there, in order, with the range it was asked for.
        expect(out.windows!.map((w) => w.range)).toEqual(windows);
        const cut = out.windows!.findIndex((w) => w.truncated);
        expect(cut).toBeGreaterThanOrEqual(0);
        expect(cut).toBeLessThan(windows.length - 1);
        out.windows!.forEach((w, i) => {
          const whole = lines.slice(w.range.start - 1, w.range.end).join('\n');
          if (i < cut) {
            expect(w).toEqual({ range: windows[i], content: whole });
          } else if (i === cut) {
            expect(w.truncated).toBe(true);
            expect(whole.startsWith(w.content)).toBe(true);
            expect(w.content.length).toBeLessThan(whole.length);
          } else {
            expect(w).toEqual({ range: windows[i], content: '', truncated: true });
          }
        });
        // The windows returned without content are named by the hint, by their range.
        const emptied = windows.slice(cut + 1);
        expect(emptied.length).toBeGreaterThan(0);
        for (const w of emptied) {
          expect(out.truncationHint).toContain(channel === 'rest' ? `${w.start}-${w.end}` : `{ start: ${w.start}, end: ${w.end} }`);
        }
      }
    });

    it('[ac:ac-truncationhint-ucietego-odczytu-artef] a truncated content view names in truncationHint the windows whose content was not returned, packed by size, in the channel spelling', () => {
      // K21 (M36 `1qphdsdz`): the hint carries the ready arguments of the next
      // calls — the rest of the cut window from its first unreturned line, then
      // the emptied windows, packed by size so that each call returns its
      // windows whole. Following the hint reads every window to its end.
      const file = Array.from({ length: 60 }, (_, i) => `row ${i + 1} ${'x'.repeat(40)}`).join('\n');
      const lines = file.split('\n');
      const ctx = { kind: 'brief' as const, path: 'b.md' };
      const windows = [
        { start: 1, end: 10 },
        { start: 15, end: 24 },
        { start: 30, end: 39 },
        { start: 45, end: 54 },
      ];
      const budgetChars = artifactResponseChars(readArtifact(file, { range: windows[0]! }, ctx)) + 300;
      const expected = new Map<number, string>();
      for (const w of windows) for (let l = w.start; l <= w.end; l++) expected.set(l, lines[l - 1]!);

      for (const channel of ['tool', 'rest'] as const) {
        const cctx = { ...ctx, budgetChars, channel };
        /** The calls a hint proposes, each a list of windows, parsed from the channel's spelling. */
        const proposed = (hint: string): Array<Array<{ start: number; end: number }>> => {
          const calls = hint.slice(hint.indexOf('read on with ') + 'read on with '.length).split(', then with ');
          return calls.map((call) => {
            if (channel === 'rest') {
              const m = /^\?view=operation&range=([\d,-]+)$/.exec(call);
              expect(m).not.toBeNull();
              return m![1]!.split(',').map((p) => {
                const [start, end] = p.split('-').map(Number);
                return { start: start!, end: end! };
              });
            }
            expect(call).toMatch(/^range: (\[|\{)/);
            return [...call.matchAll(/\{ start: (\d+), end: (\d+) \}/g)].map((m) => ({ start: Number(m[1]), end: Number(m[2]) }));
          });
        };
        const read = new Map<number, string>();
        const collect = (out: ReturnType<typeof readArtifact>): void => {
          for (const w of out.windows!) {
            w.content.split('\n').forEach((text, i) => {
              if (w.content.length > 0) read.set(w.range.start + i, text);
            });
          }
        };

        const first = readArtifact(file, { range: windows }, cctx);
        expect(first.truncated).toBe(true);
        collect(first);
        const cutWindow = first.windows!.find((w) => w.truncated)!;
        const keptLines = cutWindow.content.length > 0 ? cutWindow.content.split('\n').length : 0;
        const calls = proposed(first.truncationHint!);
        // The hint starts at the first unreturned line of the cut window and
        // then lists the emptied windows, in line order.
        const cutIndex = first.windows!.indexOf(cutWindow);
        expect(calls.flat()).toEqual([
          { start: cutWindow.range.start + keptLines, end: cutWindow.range.end },
          ...windows.slice(cutIndex + 1),
        ]);
        // Packed by size: not every unreturned window fits one call here.
        expect(calls.length).toBeGreaterThan(1);
        if (channel === 'rest') expect(first.truncationHint).not.toContain('range: ');
        else expect(first.truncationHint).not.toContain('?view=operation');

        // The retry with the hint reads the content to its end: each packed
        // call fits the budget, so its windows come back whole.
        for (const next of calls) {
          const out = readArtifact(file, { range: next.length === 1 ? next[0]! : next }, cctx);
          expect(out.truncated).toBe(false);
          expect(artifactResponseChars(out)).toBeLessThanOrEqual(budgetChars);
          collect(out);
        }
        expect(read).toEqual(expected);
      }
    });

    it('a hit fragment is the line cut to HUNK_WINDOW_CHARS around the match', () => {
      const pad = 'x'.repeat(HUNK_WINDOW_CHARS + 50);
      const file = ['# Doc', `${pad}NEEDLE${pad}`].join('\n');
      const out = readArtifact(file, { regex: 'needle' }, { kind: 'brief', path: 'b.md' });
      const [hit] = out.hits!;
      expect(hit!.line).toBe(2);
      expect(hit!.fragment).toBe(`${'x'.repeat(HUNK_WINDOW_CHARS)}NEEDLE${'x'.repeat(HUNK_WINDOW_CHARS)}`);
    });

    it('a multiline or over-long pattern of the hits view is INVALID_ARGUMENT', () => {
      const file = '# Doc\nalpha\nbeta';
      const ctx = { kind: 'patch' as const, path: 'x.md' };
      for (const regex of ['alpha\\nbeta', 'alpha[\\s\\S]*beta', '(?s)alpha', 'alpha\nbeta']) {
        const err = refusal(() => readArtifact(file, { regex }, ctx));
        expect(err).toBeInstanceOf(DomainError);
        expect(err.code).toBe('INVALID_ARGUMENT');
        expect(err.message).toContain('get_patch');
      }
      // A negated class with \n stays within one line and is accepted.
      expect(readArtifact(file, { regex: '^[^\\n]*eta' }, ctx).hits!.map((h) => h.line)).toEqual([3]);

      const long = refusal(() => readArtifact(file, { regex: 'a'.repeat(MAX_PATTERN_CHARS + 1) }, ctx));
      expect(long.code).toBe('INVALID_ARGUMENT');
      expect(long.message).toContain(String(MAX_PATTERN_CHARS));
      const longQuery = refusal(() => readArtifact(file, { query: 'a'.repeat(MAX_PATTERN_CHARS + 1) }, ctx));
      expect(longQuery.code).toBe('INVALID_ARGUMENT');
      // The refusal names the parameter the caller passed, and its hint is a
      // ready argument in the caller's channel spelling.
      expect(longQuery.message).toContain('query is');
      expect(longQuery.message).toContain(String(MAX_PATTERN_CHARS + 1));
      expect(longQuery.message).toContain('get_patch');
      expect(longQuery.hint).toContain('query: "');
      expect(long.message).toContain('regex is');
      expect(long.hint).toContain('regex: "');
      const restCtx = { ...ctx, channel: 'rest' as const };
      const restQuery = refusal(() => readArtifact(file, { query: 'a'.repeat(MAX_PATTERN_CHARS + 1) }, restCtx));
      expect(restQuery.code).toBe('INVALID_ARGUMENT');
      expect(restQuery.message).toContain('query');
      expect(restQuery.hint).toContain('?view=operation&query=');
      expect(restQuery.hint).not.toContain('get_patch(');
      const restRegex = refusal(() => readArtifact(file, { regex: 'a'.repeat(MAX_PATTERN_CHARS + 1) }, restCtx));
      expect(restRegex.hint).toContain('?view=operation&regex=');
      // An empty pattern's hint also carries the route's projection in rest.
      const restEmptyQuery = refusal(() => readArtifact(file, { query: '   ' }, restCtx));
      expect(restEmptyQuery.code).toBe('INVALID_ARGUMENT');
      expect(restEmptyQuery.hint).toContain('?view=operation&query=');
      const restEmptyRegex = refusal(() => readArtifact(file, { regex: '' }, restCtx));
      expect(restEmptyRegex.code).toBe('INVALID_ARGUMENT');
      expect(restEmptyRegex.hint).toContain('?view=operation&regex=');
      expect(refusal(() => readArtifact(file, { query: 'alpha\nbeta' }, ctx)).code).toBe('INVALID_ARGUMENT');
      expect(refusal(() => readArtifact(file, { regex: '(' }, ctx)).code).toBe('INVALID_ARGUMENT');
    });

    it('the budget defaults to DEFAULT_BUDGET_CHARS and is lowered through ctx', () => {
      expect(artifactReadBudget({ kind: 'plan', path: 'p.md' })).toBe(DEFAULT_BUDGET_CHARS);
      expect(artifactReadBudget({ kind: 'plan', path: 'p.md', budgetChars: 300 })).toBe(300);
      const out = readArtifact('# Title\nshort', {}, { kind: 'plan', path: 'p.md' });
      expect('outline' in out).toBe(false);
      expect(out.windows![0]!.content).toBe('# Title\nshort');
    });
  });

  it('narrowing happens before measuring, so a small window of a huge file is not reported truncated', () => {
    const huge = Array.from({ length: 200_000 }, (_, i) => `line ${i + 1}`).join('\n');
    const out = readArtifactWindow(huge, { start: 1, end: 3 }, { kind: 'brief', path: 'big.md' });
    expect(out.truncated).toBeUndefined();
    expect(out.content).toBe('line 1\nline 2\nline 3');
  });
});
