/**
 * 0.2.95 — the two barriers both search operations share.
 *
 * Tested here rather than through either operation because they belong to
 * NEITHER: a pattern's cost has nothing to do with whether the unit of matching
 * is a line or a field value. The end-to-end halves — that `search_pages` and
 * `search_entities` actually consult them — live with each operation's contract.
 */

import { describe, expect, it } from 'vitest';

import { MAX_PATTERN_CHARS, SEARCH_TIME_BUDGET_MS } from '../budget.js';
import { isDiscoveryError } from '../errors.js';
import { assertPatternWithinLimit, startSearchBudget } from './guards.js';

function refusal(fn: () => void): { code: string; message: string; hint: string } {
  try {
    fn();
  } catch (err) {
    if (!isDiscoveryError(err)) throw err;
    return { code: err.code, message: err.message, hint: err.hint };
  }
  throw new Error('expected a refusal');
}

describe('search guards: the pattern-length ceiling', () => {
  it('[ac:ac-wzorzec-regex-dluzszy-niz-limit-dlugo] accepts a pattern AT the limit and refuses the one past it', () => {
    // The boundary itself, from both sides: an off-by-one here is a valve that
    // either rejects legitimate patterns or lets the pathological one through.
    expect(() => assertPatternWithinLimit('a'.repeat(MAX_PATTERN_CHARS), 'search_pages')).not.toThrow();
    const err = refusal(() => assertPatternWithinLimit('a'.repeat(MAX_PATTERN_CHARS + 1), 'search_pages'));
    expect(err.code).toBe('INVALID_ARGUMENT');
    // The BOUNDARY in the message, not just "too long": without the number the
    // caller shortens by guesswork.
    expect(err.message).toContain(String(MAX_PATTERN_CHARS));
    expect(err.message).toContain(String(MAX_PATTERN_CHARS + 1));
  });

  it('[ac:ac-wzorzec-regex-dluzszy-niz-limit-dlugo] refuses identically for both operations, naming the one it refused for', () => {
    for (const operation of ['search_pages', 'search_entities'] as const) {
      const err = refusal(() => assertPatternWithinLimit('a'.repeat(MAX_PATTERN_CHARS + 1), operation));
      expect(err.code).toBe('INVALID_ARGUMENT');
      expect(err.message).toContain(operation);
      expect(err.message).toContain(String(MAX_PATTERN_CHARS));
    }
  });
});

describe('search guards: the time budget', () => {
  /** A clock the test drives, so tripping the budget costs no wall time. */
  function clock(start = 1_000): { now: () => number; advance: (ms: number) => void } {
    let t = start;
    return { now: () => t, advance: (ms) => void (t += ms) };
  }

  it('stays quiet while the budget holds', () => {
    const c = clock();
    const budget = startSearchBudget('search_entities', 100, c.now);
    budget.run(() => c.advance(99));
    expect(() => budget.assertNotExhausted()).not.toThrow();
  });

  it('[ac:ac-przebieg-ktorego-wykonanie-wzorca-mie] time spent OUTSIDE run() — a slow enumeration, a slow read — never exhausts the budget', () => {
    const c = clock();
    const budget = startSearchBudget('search_pages', 100, c.now);
    for (let unit = 0; unit < 10; unit++) {
      c.advance(1_000); // listing the scope / reading the unit: ten times the budget each
      budget.assertNotExhausted();
      budget.run(() => c.advance(5)); // matching the unit: cheap
    }
    // 10 × 1 000 ms of reads, 50 ms of pattern execution: under a 100 ms budget.
    expect(() => budget.assertNotExhausted()).not.toThrow();
  });

  it('[ac:ac-przebieg-ktorego-wykonanie-wzorca-mie] time spent INSIDE run() accumulates across units and exhausts the budget', () => {
    const c = clock();
    const budget = startSearchBudget('search_entities', 100, c.now);
    budget.run(() => c.advance(60));
    expect(() => budget.assertNotExhausted()).not.toThrow();
    budget.run(() => c.advance(40));
    expect(refusal(() => budget.assertNotExhausted()).code).toBe('SEARCH_BUDGET_EXCEEDED');
  });

  it('run() returns what the pattern phase returns, and charges its time even when it throws', () => {
    const c = clock();
    const budget = startSearchBudget('search_pages', 100, c.now);
    expect(budget.run(() => 42)).toBe(42);
    expect(() =>
      budget.run(() => {
        c.advance(100);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(refusal(() => budget.assertNotExhausted()).code).toBe('SEARCH_BUDGET_EXCEEDED');
  });

  it('[ac:ac-przebieg-wyszukiwania-ktory-wyczerpie] answers SEARCH_BUDGET_EXCEEDED, never INVALID_ARGUMENT', () => {
    const c = clock();
    const budget = startSearchBudget('search_entities', 100, c.now);
    budget.run(() => c.advance(100));
    const err = refusal(() => budget.assertNotExhausted());
    // The distinction the code exists for: the pattern was VALID, so an argument
    // error would send the caller to fix the one thing that was right.
    expect(err.code).toBe('SEARCH_BUDGET_EXCEEDED');
    expect(err.code).not.toBe('INVALID_ARGUMENT');
  });

  it('[ac:ac-kazdy-parametr-ktory-odmowa-search-bu] names the scope valves of the operation that ran, and only those', () => {
    const c = clock();
    const entities = startSearchBudget('search_entities', 0, c.now);
    const entityErr = refusal(() => entities.assertNotExhausted());
    // search_entities has ONE valve: `fields`. `type` is a required address,
    // not a narrowing, and limit/offset/mode shape only the answer.
    expect(entityErr.message).toContain('fields');
    expect(entityErr.message).not.toMatch(/\btype\b/);
    for (const notAValve of ['--type', 'limit', 'offset', 'mode']) {
      expect(entityErr.message).not.toContain(notAValve);
      expect(entityErr.hint).not.toContain(notAValve);
    }
    // The retry keeps the required `type` as it was — it narrows with `fields`.
    expect(entityErr.hint).toContain('fields: [');
    expect(entityErr.hint).toContain('type: "<the same type>"');

    const pages = startSearchBudget('search_pages', 0, c.now);
    const pageErr = refusal(() => pages.assertNotExhausted());
    for (const valve of ['rootId', 'pathInclude', 'pathExclude', 'anchors']) {
      expect(pageErr.message).toContain(valve);
    }
    for (const notAValve of ['--root-id', '--path-include', 'limit', 'offset', 'mode']) {
      expect(pageErr.message).not.toContain(notAValve);
      expect(pageErr.hint).not.toContain(notAValve);
    }

    // The message speaks of executing the pattern, not of a scan.
    for (const err of [entityErr, pageErr]) {
      expect(err.message).toContain('executing the pattern in this run used up its 0 ms budget before finishing');
      expect(err.message).not.toContain('scan budget');
    }

    // Every refusal in this catalogue owes navigation, and a budget error's
    // navigation is the narrower CALL — not a restatement of the refusal.
    expect(entityErr.hint).toContain('search_entities({');
    expect(pageErr.hint).toContain('search_pages({');
  });

  it('defaults to the core constant when no override is passed', () => {
    const c = clock();
    const budget = startSearchBudget('search_pages', undefined, c.now);
    budget.run(() => c.advance(SEARCH_TIME_BUDGET_MS - 1));
    expect(() => budget.assertNotExhausted()).not.toThrow();
    budget.run(() => c.advance(1));
    expect(refusal(() => budget.assertNotExhausted()).code).toBe('SEARCH_BUDGET_EXCEEDED');
  });
});
