/**
 * M39 — the discovery core's error catalogue.
 *
 * "Navigation in an error is a dimension, not a courtesy." An agent that gets
 * `SECTION_NOT_FOUND` and nothing else has been told to guess; the session that
 * motivated this module burned thirteen turns guessing paths. So the factories
 * below do not accept a bare message: every `*_NOT_FOUND` takes the alternatives
 * that DO exist, and every `INVALID_ARGUMENT` takes the call that would have
 * worked. The type system is what keeps that promise — you cannot construct a
 * navigation-free error through this file.
 *
 * Transports MAP these codes onto their own surface (CLI exit codes, MCP
 * `tool_result.error`); they never define their own.
 */

/**
 * The catalogue itself, as a value — the type below is derived from it, so a
 * test can read the set the core owns rather than trusting this comment.
 *
 * 2.1.26 (M39 `7dad4wt0`) — **ambiguity has no code.** `AMBIGUOUS_ENTITY` and
 * `AMBIGUOUS_PAGE` left the catalogue, together with their factories. Every
 * identity regime takes a key that does not admit ambiguity — the type beside a
 * slug, the root beside a path — and a phrase that DOES match several things is
 * answered by `resolve_identity` with a scored candidate list, never a refusal.
 *
 * `INDEX_NOT_MATERIALIZED` stays in the catalogue (no projection has been built
 * for this project), but NO operation returns it: executing an operation belongs
 * to the server process, which builds the projection before it serves the
 * project, and a caller with no server gets `SERVER_NOT_RUNNING` from the CLI
 * (M11) instead. There is accordingly no factory for it here.
 *
 * 2.2.8 (M29) — the old acceptance criterion "a missing table gives
 * `INDEX_NOT_MATERIALIZED`" is deprecated and no test carries it any more. A
 * missing table of a projected type is not a refusal: the projection readers
 * (`db/projection-read.ts`) read it as an empty collection.
 */
export const DISCOVERY_ERROR_CODES = [
  'ENTITY_NOT_FOUND',
  'SECTION_NOT_FOUND',
  'PAGE_NOT_FOUND',
  'INVALID_TYPE',
  'INVALID_ARGUMENT',
  'INDEX_NOT_MATERIALIZED',
  'INDEX_STALE',
  'SEARCH_BUDGET_EXCEEDED',
] as const;

export type DiscoveryErrorCode = (typeof DISCOVERY_ERROR_CODES)[number];

export class DiscoveryError extends Error {
  readonly name = 'DiscoveryError';
  constructor(
    readonly code: DiscoveryErrorCode,
    message: string,
    readonly hint: string,
  ) {
    super(message);
  }

  /** The wire shape every transport re-frames. */
  toJSON(): { error: string; code: DiscoveryErrorCode; message: string; hint: string } {
    return { error: this.message, code: this.code, message: this.message, hint: this.hint };
  }
}

export function isDiscoveryError(err: unknown): err is DiscoveryError {
  return err instanceof DiscoveryError;
}

/**
 * Renders alternatives without letting a long list become the whole payload —
 * a hint that costs more tokens than the answer is its own kind of failure.
 */
function sample(values: readonly string[], max = 12): string {
  if (!values.length) return 'none';
  const head = values.slice(0, max).join(', ');
  return values.length > max ? `${head}, … (${values.length} total)` : head;
}

export function entityNotFound(
  type: string,
  slug: string,
  alternatives: readonly string[],
): DiscoveryError {
  return new DiscoveryError(
    'ENTITY_NOT_FOUND',
    `no ${type} with slug '${slug}'`,
    `known ${type} slugs: ${sample(alternatives)}. Use resolve_identity to match a partial name.`,
  );
}

export function sectionNotFound(anchor: string, alternatives: readonly string[]): DiscoveryError {
  return new DiscoveryError(
    'SECTION_NOT_FOUND',
    `no section with anchor '${anchor}'`,
    alternatives.length
      ? `nearby anchors: ${sample(alternatives)}. Use search_pages to find a section by text — a hit carries the anchor — or get_page_outline for a page's anchors.`
      : "Use search_pages to find a section by text — a hit carries the anchor — or get_page_outline for a page's anchors.",
  );
}

export function pageNotFound(
  rootId: string,
  pagePath: string,
  rootIds: readonly string[],
): DiscoveryError {
  return new DiscoveryError(
    'PAGE_NOT_FOUND',
    `no page '${pagePath}' in root '${rootId}' (page roots: ${rootIds.join(', ')})`,
    `page roots in this project: ${sample(rootIds)}. Use list_pages({ rootId }) to see what a root contains.`,
  );
}

export function invalidType(type: string, activeTypes: readonly string[]): DiscoveryError {
  return new DiscoveryError(
    'INVALID_TYPE',
    `entity type '${type}' is unknown or not active in this project`,
    `active types: ${sample(activeTypes)}.`,
  );
}

/**
 * `correction` is the call that WOULD have worked — not a restatement of the
 * refusal. "rootId is required" is a refusal; `get_page({ rootId: "pages", path })`
 * is navigation.
 */
export function invalidArgument(message: string, correction: string): DiscoveryError {
  return new DiscoveryError('INVALID_ARGUMENT', message, correction);
}

/**
 * 0.2.77 (M39) — the projection EXISTS but has been marked as no longer
 * describing the state of the files.
 *
 * Its catalogue sibling, `INDEX_NOT_MATERIALIZED`, is a different answer to a
 * different question, and that difference is what earned this a code of its own:
 * `INDEX_NOT_MATERIALIZED` means "there is no projection for this project — give
 * up", `INDEX_STALE` means "there is one, and it is out of date — rebuild and
 * retry". The two send the caller in opposite directions.
 *
 * The refusal is FAIL-CLOSED and applies to every projection owner: a read that
 * hands out coordinates or identities the caller then WRITES against is refused
 * rather than answered from pre-recompute state. A quiet answer off stale data is
 * content corruption, not a stale view.
 *
 * `message` carries the marking's SCOPE (global, or the artifacts marked) because
 * that is what tells the caller whether anything else still works; `hint` carries
 * the rebuild path, because a refusal with no way out is just a dead end.
 */
export function indexStale(
  projection: string,
  scope: 'global' | readonly string[],
): DiscoveryError {
  const where =
    scope === 'global'
      ? 'the whole projection is marked'
      : `marked artifacts: ${sample(scope)}`;
  return new DiscoveryError(
    'INDEX_STALE',
    `projection '${projection}' is marked stale and no longer describes the files on disk (${where})`,
    `Rebuild it — POST /api/projects/:id/_meta/index-status/rebuild with { "projection": "${projection}" }, ` +
      'or open Settings → Index status and press Rebuild — then retry. ' +
      'get_page still answers with content and a valid expectedHash while this projection refuses.',
  );
}

/**
 * 0.2.95 (M39) — executing the caller's pattern ran out of TIME, and the two
 * codes it is deliberately NOT are the whole point of it existing.
 *
 * 2.2.30 (M39 `natn4nos`, `7dad4wt0`; M43 `pattern-barrier`) — the budget is
 * the PATTERN-EXECUTION budget, not a scan budget: enumerating the scope,
 * reading content and I/O are never charged, so the message speaks of
 * executing the pattern and names only the operation's scope valves —
 * `search_pages`: `rootId`, `pathInclude`/`pathExclude`, `anchors`;
 * `search_entities`: `fields`. Neither `type` (a required address, not a
 * narrowing) nor `limit`/`offset`/`mode` (they shape the answer, not the
 * pattern's work) is offered as a valve.
 *
 * Not `INVALID_ARGUMENT`: the argument was valid, and the very same pattern
 * completes over a narrower scope. Answering with an argument error would send
 * the caller to correct the one thing that was right, and it would learn the
 * wrong lesson about its own pattern. Not a hang either — the loop checks
 * between match units, so the operation always answers something.
 *
 * And not a partial result with `truncated: true`, which was the tempting third
 * option: a caller reads a short list as "that is all there is", which is the
 * silent false negative the rest of this catalogue exists to prevent.
 *
 * `message` carries the narrowing VALVES because narrowing the scope is the only
 * action that changes the outcome; `hint` carries the call that would have
 * worked, like every other refusal here.
 */
export function searchBudgetExceeded(
  operation: 'search_pages' | 'search_entities',
  budgetMs: number,
): DiscoveryError {
  const { valves, retry } = SEARCH_NARROWING[operation];
  return new DiscoveryError(
    'SEARCH_BUDGET_EXCEEDED',
    `${operation}: executing the pattern in this run used up its ${budgetMs} ms budget before finishing ` +
      `(stopped between match units) — the pattern is valid, the scope it ran over is too wide. ` +
      `Retry with the pattern unchanged and the scope narrowed with ${valves}.`,
    retry,
  );
}

const SEARCH_NARROWING = {
  search_pages: {
    valves:
      'rootId (one root at a time), pathInclude / pathExclude (only the pages worth matching) ' +
      'or anchors (only the named sections)',
    retry:
      // No literal root id here: the core has no default root and must not name
      // one even as an example — `list_pages` is where a caller learns its ids.
      'search_pages({ regex: "<the same pattern>", rootId: "<one of your roots>", pathInclude: "^modules/" })',
  },
  search_entities: {
    // `fields` is the ONE valve: the type stays the type the caller asked
    // about, and limit/offset cut only the materialized answer (M39 `xjm4tqik`).
    valves: 'fields (only the field paths worth matching)',
    retry: 'search_entities({ type: "<the same type>", fields: ["title"], regex: "<the same pattern>" })',
  },
} as const;
