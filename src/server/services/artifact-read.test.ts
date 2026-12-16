import { describe, expect, it } from 'vitest';
import {
  applyArtifactRange,
  budgetArtifactContent,
  readArtifactWindow,
  windowBody,
  ARTIFACT_FAMILY_ERROR_CODES,
} from './artifact-read.js';
import {
  ARTIFACT_READ_FAMILY,
  ARTIFACT_ROOT_KIND,
  artifactHeaderContract,
  type ArtifactKind,
} from './artifact-registry.js';
import { kindSelects } from '../../shared/root-kinds.js';
import { DEFAULT_BUDGET_CHARS } from '../discovery/budget.js';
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
    const positions = ['list', 'getWithWindow', 'search', 'responseBudget', 'threadIsolation'] as const;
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
    expect(ARTIFACT_READ_FAMILY.patch.getWithWindow).toContain('get_patch({ range? })');
    expect(ARTIFACT_READ_FAMILY.patch.getWithWindow).not.toContain('path defaults');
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

  it('narrowing happens before measuring, so a small window of a huge file is not reported truncated', () => {
    const huge = Array.from({ length: 200_000 }, (_, i) => `line ${i + 1}`).join('\n');
    const out = readArtifactWindow(huge, { start: 1, end: 3 }, { kind: 'brief', path: 'big.md' });
    expect(out.truncated).toBeUndefined();
    expect(out.content).toBe('line 1\nline 2\nline 3');
  });
});
