/**
 * M39 — the two barriers every scanning operation shares, and the reason they
 * are a module rather than two lines in each search.
 *
 * `search_pages` and `search_entities` disagree about almost everything: one
 * matches a line, the other a whole field value; one refuses a pattern that
 * crosses a newline, the other accepts it as the point. What they have in common
 * is the COST of a hostile pattern, and that has nothing to do with either's unit
 * of matching — so it lives here, imported by both, and neither search module
 * imports the other.
 *
 * The rule "one match per line" was doing duty as a protection before 0.2.95 and
 * never was one: backtracking within a single line is already unbounded, and it
 * grows exponentially in the PATTERN, which no per-line rule bounds.
 *
 * Both barriers are the shared rule `pattern-barrier` (M43 `b0el3x4b`); their
 * values and their measure come from the discovery core (M39 `b7dg3xq2`,
 * `natn4nos`). 2.2.30 — the time budget measures the PATTERN, not the run: it
 * charges only the time in which the caller's pattern executes (matching a unit
 * and, in `hits` mode, computing the fragments), and never enumerating the
 * scope, reading content, waiting on I/O, sorting or serializing. A new phase
 * of a run is classified by that one property — does it execute the caller's
 * pattern — not by a list of examples. The barrier does NOT cap the wall-clock
 * time of a run: that depends on the scope, and narrowing the scope is the job
 * of each operation's scope valves.
 */

import { MAX_PATTERN_CHARS, SEARCH_TIME_BUDGET_MS } from '../budget.js';
import { invalidArgument, searchBudgetExceeded } from '../errors.js';

/** The two operations that scan, so an error can key its navigation off one. */
export type SearchOperation = 'search_pages' | 'search_entities';

/**
 * 2.2.10 (M36 `1qphdsdz`) — every operation that accepts a pattern, so the
 * length ceiling can name the one it refused for. Beside the two scans, the
 * hits view of the artifact read contract (`get_<kind>`) quotes the line
 * dialect of M39 and therefore its ceiling too. Only the two scans run under
 * the time budget, which is why `startSearchBudget` keeps `SearchOperation`.
 */
export type PatternOperation = SearchOperation | `get_${string}`;

/**
 * Barrier 1 — the pattern LENGTH ceiling, and it must run before the pattern is
 * compiled.
 *
 * Compilation is itself the unbounded step for a big enough pattern, so a check
 * placed after it would be a guard that has already paid the cost it exists to
 * refuse. `message` quotes the boundary, because "too long" without the number
 * leaves the caller shortening by guesswork.
 */
export function assertPatternWithinLimit(pattern: string, operation: PatternOperation): void {
  if (pattern.length <= MAX_PATTERN_CHARS) return;
  throw invalidArgument(
    `regex is ${pattern.length} characters; ${operation} accepts at most ${MAX_PATTERN_CHARS}`,
    'shorten the pattern — a long alternation is almost always several narrower calls, ' +
      `e.g. ${operation}({ regex: "^(GET|POST) /v1/" }) rather than one branch per route`,
  );
}

/**
 * The pattern-execution budget of ONE run.
 *
 * It is an accumulator, not a deadline: only what runs inside `run` is charged.
 * Everything else a run does — listing the scope, reading a page or an entity,
 * awaiting I/O, sorting, serializing — happens outside `run` and costs the
 * budget nothing, however long it takes.
 */
export interface SearchBudget {
  /**
   * Executes `fn` — a phase that executes the caller's pattern — and charges its
   * elapsed time to the budget. The time is charged even when `fn` throws.
   *
   * Wrap ONLY pattern execution in it: matching one unit, computing the
   * fragments of a hit. Wrapping a read or an enumeration would make the barrier
   * measure the disk and the load instead of the pattern, and its refusal would
   * then send the caller to narrow a scope that was never the problem.
   */
  run<T>(fn: () => T): T;
  /**
   * Throws `SEARCH_BUDGET_EXCEEDED` once the accumulated pattern-execution time
   * has used up the budget.
   *
   * Call it BETWEEN match units — never inside the match of a single unit, where
   * there is no interruption point to take.
   */
  assertNotExhausted(): void;
}

/**
 * Barrier 2 — the time budget on executing the caller's pattern in one run, for
 * the patterns short enough to accept and slow enough to matter.
 *
 * `now` is injectable for one reason only: a test must be able to trip the budget
 * — and to simulate a slow enumeration or a slow read that must NOT trip it —
 * without spending five seconds of the suite doing it. Nothing in production
 * passes it, and no transport exposes `budgetMs` — the caller's valves are the
 * scope of the operation (`search_pages`: `rootId`, `pathInclude`/`pathExclude`,
 * `anchors`; `search_entities`: `fields`), never the clock. A caller who could
 * raise its own budget would just move the hang further out.
 */
export function startSearchBudget(
  operation: SearchOperation,
  budgetMs: number = SEARCH_TIME_BUDGET_MS,
  now: () => number = () => Date.now(),
): SearchBudget {
  let spentMs = 0;
  return {
    run<T>(fn: () => T): T {
      const started = now();
      try {
        return fn();
      } finally {
        spentMs += now() - started;
      }
    },
    assertNotExhausted() {
      if (spentMs >= budgetMs) throw searchBudgetExceeded(operation, budgetMs);
    },
  };
}
