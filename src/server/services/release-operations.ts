/**
 * 2.1.11 — the release read operations, ONE function per catalog row.
 *
 * `release_list`, `release_show` and `release_diff` used to be computed inside
 * the MCP adapter (`mcp/release-tools/index.ts`): filter validation, windows,
 * projection and the response budget lived there, and REST answered only the raw
 * L2 shape. That made the payload a property of one channel. Here it is a
 * property of the OPERATION: the MCP tool, the REST routes with `view=operation`
 * and the `c4s release-*` commands (through those routes) all call these
 * functions with the operation's own parameters, so the three channels cannot
 * disagree about a filter, a window or a hint.
 *
 * The functions take the MCP input schema's parameters verbatim; a channel only
 * translates its own transport (query keys, flags) into them.
 */

import { DomainError } from './tags.js';
import { splitPageKey, type ReleaseReadScope, type ReleaseService } from './release.js';
import { CURRENT_RELEASE_NAME, type Release } from '../../shared/entities.js';
import type { Root } from '../../shared/types.js';
import {
  DEFAULT_PAGE_LIMIT,
  projectReleaseDiff,
  projectReleasePresence,
  projectReleaseShow,
} from '../mcp/release-tools/projection.js';
import { ENTITY_VIEW_VALUES, type EntityView } from '../mcp/release-tools/types.js';
import type {
  EntityTypeFilter,
  IncludeFilter,
  MCPReleaseDiff,
  MCPSpecSnapshot,
  ReleasePresence,
  ReleaseShowProjection,
} from '../mcp/release-tools/types.js';

export interface ReleaseOperationDeps {
  releaseService: ReleaseService;
  /**
   * 2.1.8: the project's PAGE roots (`kind: pages`) — the only roots a
   * `roots`/`paths` filter may name. Any other id (unknown, or a system root
   * such as `plans`/`entities`) is refused with this list.
   */
  roots: () => ReadonlyArray<Pick<Root, 'id'>>;
}

/**
 * The literals that name STATES rather than releases. `current` is HEAD and is
 * legal only on the right side of a diff; `initial` and `null` are the empty
 * state and are legal only on the left side.
 */
export const INITIAL_RELEASE_LITERAL = 'initial';
export const NULL_RELEASE_LITERAL = 'null';

/** The dimensions of `release_show` — files have no snapshot, so no `'files'` here. */
export const INCLUDE_VALUES = ['pages', 'entities'] as const;
export const DEFAULT_INCLUDE: IncludeFilter[] = ['pages', 'entities'];
/**
 * 2.1.121 (M17 `y6gh55n5`, mcp-tool `release-tools-release-diff`) — the
 * dimensions of `release_diff`: `'files'` brings the files of release-flag
 * roots without a structural diff; the default is all three.
 */
export const DIFF_INCLUDE_VALUES = ['pages', 'entities', 'files'] as const;
export const DEFAULT_DIFF_INCLUDE: IncludeFilter[] = ['pages', 'entities', 'files'];

export interface ReleaseListParams {
  limit?: number;
  offset?: number;
}

export interface ReleaseShowParams {
  releaseName: string;
  include?: IncludeFilter[];
  entityTypes?: EntityTypeFilter[];
  /** 2.1.118 — full page keys `<rootId>/<relPath>`; same rules as in `release_diff`. */
  paths?: string[];
  /** 2.1.118 — bare slugs of the ONE type in `entityTypes`; same rules as in `release_diff`. */
  slugs?: string[];
  /** 2.1.118 — `presence` answers presence rows (`ReleasePresence`) instead of identification. */
  projection?: ReleaseShowProjection;
  limit?: number;
  offset?: number;
}

export interface ReleaseDiffParams {
  fromReleaseName: string | null;
  toReleaseName: string;
  include?: IncludeFilter[];
  entityTypes?: EntityTypeFilter[];
  slugs?: string[];
  roots?: string[];
  paths?: string[];
  summaryOnly?: boolean;
  limit?: number;
  offset?: number;
  sectionOffset?: number;
  sectionLimit?: number;
  /**
   * 2.1.193 (M17 `t7d0uj8j`) — `changes` (default): an `update` as `hunks`;
   * `full`: as both full states. Any other value is `VALIDATION`, also with
   * `summaryOnly: true`, which then ignores it.
   */
  entityView?: EntityView;
}

export function releaseListOperation(
  deps: ReleaseOperationDeps,
  params: ReleaseListParams,
): { releases: Release[]; total: number } {
  const { limit, offset } = resolvePagination(params.limit, params.offset);
  const all = deps.releaseService.listReleases();
  return { releases: all.slice(offset, offset + limit), total: all.length };
}

/**
 * `release_show`, step by step (2.1.118, spec-operation `release-show`):
 *   1. validation — the SAME filter rules and refusals as `release_diff`
 *      (`validateDiffFilters`: every single-filter refusal — `include`,
 *      `entityTypes`, `slugs`, `paths` — before any `CONFLICTING_FILTERS`),
 *      then the window;
 *   2. the name resolves to its release (`RELEASE_NOT_FOUND` for a literal);
 *   3. the read — ONE pass over the tree of the release's marker, over the
 *      same pathspecs as `release_diff`: `paths`, `entityTypes`, `slugs` and the
 *      dimensions of `include` narrow what is READ (`readReleaseState`);
 *   4. the projection — identification (default) or presence; entity rows carry
 *      `rejected` in both; then `total`, the window and the budget.
 * An item a filter names but the release does not hold is no error: no row in
 * identification, a row `exists: false` in presence.
 */
export async function releaseShowOperation(
  deps: ReleaseOperationDeps,
  params: ReleaseShowParams & { projection: ReleaseShowProjection },
): Promise<ReleasePresence>;
export async function releaseShowOperation(
  deps: ReleaseOperationDeps,
  params: ReleaseShowParams & { projection?: undefined },
): Promise<MCPSpecSnapshot>;
export async function releaseShowOperation(
  deps: ReleaseOperationDeps,
  params: ReleaseShowParams,
): Promise<MCPSpecSnapshot | ReleasePresence>;
export async function releaseShowOperation(
  deps: ReleaseOperationDeps,
  params: ReleaseShowParams,
): Promise<MCPSpecSnapshot | ReleasePresence> {
  const { projection } = params;
  const { opts, limit, offset } = validateReleaseShowParams(deps, params);
  const { include, entityTypes, slugs, paths } = opts;
  const includeEntities = include.includes('entities');
  const includePages = include.includes('pages');
  const scope: ReleaseReadScope = {
    paths,
    entityTypes,
    slugs,
    ...(includeEntities ? {} : { includeEntities: false }),
    ...(includePages ? {} : { includePages: false }),
  };
  // 2.1.111: the release's content comes from git (the tree of its marker);
  // RELEASE_CONTENT_UNAVAILABLE when its marker is in no ref's history.
  const state = await deps.releaseService.readReleaseState(deps.releaseService.resolveReleaseId(params.releaseName), scope);
  return projection === 'presence'
    ? projectReleasePresence(state, opts, { limit, offset })
    : projectReleaseShow(state, opts, { limit, offset });
}

/**
 * Step 1 of `release_show` — the filter refusals, the window and the
 * projection — as ONE function, so a read of the same filters over another
 * state (2.1.118, `spec_project_release_show` without a release: the current
 * state of a spec project, M64 `ygpbjnpf`) refuses exactly what `release_show`
 * refuses, in the same order.
 */
export function validateReleaseShowParams(
  deps: Pick<ReleaseOperationDeps, 'roots'>,
  params: Omit<ReleaseShowParams, 'releaseName'>,
): {
  opts: { include: IncludeFilter[]; entityTypes?: EntityTypeFilter[]; slugs?: string[]; paths?: string[] };
  limit: number;
  offset: number;
} {
  const { entityTypes, slugs, paths, projection } = params;
  validateDiffFilters({ include: params.include, entityTypes, slugs, paths }, deps.roots(), false);
  const { limit, offset } = resolvePagination(params.limit, params.offset);
  if (projection !== undefined && projection !== 'presence') {
    throw new DomainError('VALIDATION', `projection: unknown value '${String(projection)}' — expected presence, or omit it`);
  }
  const include = params.include ?? DEFAULT_INCLUDE;
  return { opts: { include, entityTypes, slugs, paths }, limit, offset };
}

/**
 * `release_diff`, step by step:
 *   1. validation — pagination and the section window first (a negative value is
 *      a 400 even under `summaryOnly`), then every single-filter refusal, then
 *      the combinations, then the literals of both sides;
 *   2. literals — `initial` / `null` on the left, `current` on the right,
 *      otherwise a release; `from === to` is an empty diff;
 *   3. the read — ONE pass (`readReleaseDiff`, 2.1.118 M17 `87eua06x`): every
 *      filter becomes a pathspec, so only the files the filters name are read,
 *      each at most once per side, and the delta and both side states come from
 *      that pass; a refused upgrade comes back as a row with `rejected`;
 *   4–7. projection, `slugs` narrowing before `total`, windows, budget + hint
 *      (all inside `projectReleaseDiff`).
 */
export async function releaseDiffOperation(
  deps: ReleaseOperationDeps,
  params: ReleaseDiffParams,
): Promise<MCPReleaseDiff> {
  const { limit, offset } = resolvePagination(params.limit, params.offset);
  const { sectionOffset, sectionLimit } = resolveSectionWindow(params.sectionOffset, params.sectionLimit);
  const entityView = resolveEntityView(params.entityView);
  const summaryOnly = params.summaryOnly === true;
  const { entityTypes, slugs, roots, paths } = params;
  validateDiffFilters(
    { include: params.include, entityTypes, slugs, roots, paths },
    deps.roots(),
    sectionOffset !== undefined || sectionLimit !== undefined,
  );
  const include = params.include ?? DEFAULT_DIFF_INCLUDE;
  const { from, to } = resolveDiffRange(params.fromReleaseName, params.toReleaseName);

  // The reserved literal is settled BEFORE anything resolves a name. Resolve
  // first and a real release named `current` — which `createRelease` refuses, but
  // an older database or a hand-written row could still hold — would shadow the
  // literal and silently answer a historical diff to a caller asking about HEAD.
  // Two engines, ONE projection: only `to.id` (null) says which branch answered.
  // Then each side's name resolves to its id — the right side first, so a
  // missing name is reported by the side that carries it.
  const isCurrent = to === CURRENT_RELEASE_NAME;
  const toId = isCurrent ? null : deps.releaseService.resolveReleaseId(to);
  const fromId = from === null ? null : deps.releaseService.resolveReleaseId(from);
  // 2.1.118 (M17 `y6gh55n5`): the filters narrow what is READ. A dimension
  // outside `include` brings no root into the read; `entityTypes` / `slugs`
  // narrow the entity root to those types' directories / those entities' files.
  const includeEntities = include.includes('entities');
  const includePages = include.includes('pages');
  const scope: ReleaseReadScope = {
    roots,
    paths,
    entityTypes,
    slugs,
    ...(includeEntities ? {} : { includeEntities: false }),
    ...(includePages ? {} : { includePages: false }),
    // 2.1.121: without 'files' the file-branch roots are neither read nor
    // answered (the read defaults the dimension in, like the other two).
    ...(include.includes('files') ? {} : { includeFiles: false }),
  };
  // One pass: the delta and both sides' states (the working tree for
  // `current`) — no second read of either state.
  const { raw, fromSnap, toSnap } = await deps.releaseService.readReleaseDiff(fromId, toId, scope);

  return projectReleaseDiff(raw, fromSnap, toSnap, { include, entityTypes, slugs }, {
    summaryOnly,
    limit,
    offset,
    singlePath: paths?.length === 1,
    sectionOffset,
    sectionLimit,
    entityView,
  });
}

/**
 * 2.1.193 (mcp-tool `release-tools-release-diff`) — `entityView` is checked
 * like the windows: before the `summaryOnly` branch, which then ignores it, so
 * a wrong value is a `VALIDATION` refusal in either mode.
 */
export function resolveEntityView(entityView: unknown): EntityView {
  if (entityView === undefined) return 'changes';
  if (typeof entityView === 'string' && (ENTITY_VIEW_VALUES as readonly string[]).includes(entityView)) {
    return entityView as EntityView;
  }
  throw new DomainError(
    'VALIDATION',
    `entityView: unknown value '${String(entityView)}' — expected ${ENTITY_VIEW_VALUES.join(' or ')}, or omit it`,
  );
}

/**
 * The diff window's literal matrix. Every side-swapped literal is a 400
 * `INVALID_DIFF_RANGE` — never a 404, because the caller named a STATE, just on
 * the wrong side — and so is "from nothing to HEAD": the initial brief is a claim
 * about a frozen pair, and that pairing would answer it with whatever is on disk.
 * The whole current state is `release_show`'s job.
 */
export function resolveDiffRange(
  fromReleaseName: string | null,
  toReleaseName: string,
): { from: string | null; to: string } {
  const from =
    fromReleaseName === null || fromReleaseName === NULL_RELEASE_LITERAL || fromReleaseName === INITIAL_RELEASE_LITERAL
      ? null
      : fromReleaseName;
  if (from === CURRENT_RELEASE_NAME) {
    throw new DomainError(
      'INVALID_DIFF_RANGE',
      'fromReleaseName: "current" is not a diff start — `current` (HEAD) is legal only as toReleaseName',
    );
  }
  if (toReleaseName === INITIAL_RELEASE_LITERAL || toReleaseName === NULL_RELEASE_LITERAL) {
    throw new DomainError(
      'INVALID_DIFF_RANGE',
      `toReleaseName: "${toReleaseName}" is not a diff end — the empty state is legal only as fromReleaseName`,
    );
  }
  if (from === null && toReleaseName === CURRENT_RELEASE_NAME) {
    throw new DomainError(
      'INVALID_DIFF_RANGE',
      'the empty state cannot be combined with toReleaseName: "current" — read the whole current state with release_show',
    );
  }
  return { from, to: toReleaseName };
}

const DEFAULT_OFFSET = 0;

/**
 * `limit`/`offset` of the operation window. Negative values are a loud 400
 * `INVALID_PAGINATION` (no silent clamp). The schemas keep these loose
 * (`z.number()`) so negatives reach this check rather than failing as a generic
 * schema error.
 */
export function resolvePagination(limit: unknown, offset: unknown): { limit: number; offset: number } {
  const l = typeof limit === 'number' ? limit : DEFAULT_PAGE_LIMIT;
  const o = typeof offset === 'number' ? offset : DEFAULT_OFFSET;
  if (l < 0 || o < 0) {
    throw new DomainError('INVALID_PAGINATION', 'limit and offset must be >= 0');
  }
  return { limit: l, offset: o };
}

/**
 * 2.1.5 — `release_diff`'s section window, checked with `limit`/`offset` and for
 * the same reason: a negative value is a 400 even under `summaryOnly: true`,
 * which then ignores the window. Absent stays absent — the projection tells "no
 * window" (the page whole) from an explicit one.
 */
export function resolveSectionWindow(
  sectionOffset: unknown,
  sectionLimit: unknown,
): { sectionOffset?: number; sectionLimit?: number } {
  const o = typeof sectionOffset === 'number' ? sectionOffset : undefined;
  const l = typeof sectionLimit === 'number' ? sectionLimit : undefined;
  if ((o !== undefined && o < 0) || (l !== undefined && l < 0)) {
    throw new DomainError('INVALID_PAGINATION', 'sectionOffset and sectionLimit must be >= 0');
  }
  return { ...(o !== undefined ? { sectionOffset: o } : {}), ...(l !== undefined ? { sectionLimit: l } : {}) };
}

interface DiffFilters {
  include?: IncludeFilter[];
  entityTypes?: EntityTypeFilter[];
  slugs?: string[];
  roots?: string[];
  paths?: string[];
}

/**
 * 2.1.8 (M17 m17errtx1): the `roots` filter refusal, shared by every channel of
 * `release_diff` (MCP, REST `view=operation`, `c4s release-diff`) and by the raw
 * REST release diff (`GET /api/releases/:from/diff/:to?roots=`), so they all
 * answer with one contract: an unknown id or a root of a kind other than `pages`
 * is `INVALID_ROOTS_FILTER`, never silently skipped, and the message and hint
 * list the `kind: pages` roots.
 */
export function refuseNonPageRoots(roots: readonly string[], pageRootIds: readonly string[]): void {
  const notPage = roots.find((r) => !pageRootIds.includes(r));
  if (notPage === undefined) return;
  const available = `page roots: [${pageRootIds.join(', ')}]`;
  throw new DomainError('INVALID_ROOTS_FILTER', `roots: '${notPage}' is not a page root (${available})`, available);
}

/**
 * The filter validation of `release_diff` — and, 2.1.118 (M17 `eg8ik5jc`,
 * `0l9ybcaf`), of `release_show`, which takes the same `include` /
 * `entityTypes` / `slugs` / `paths` with the same rules and refusals (it has no
 * `roots` and no section window). 2.1.11 order: EVERY single-filter refusal
 * (`INVALID_*_FILTER`, root and path checks included) before ANY combination
 * refusal (`CONFLICTING_FILTERS`) — a caller told its filters conflict fixes the
 * combination and then trips over the filter that was malformed all along.
 * `roots` and `paths` REFUSE an id that is not a page root (2.1.8: unknown, or a
 * system root) instead of silently skipping it, and the refusal names the page
 * roots.
 */
function validateDiffFilters(
  { include, entityTypes, slugs, roots, paths }: DiffFilters,
  pageRoots: ReadonlyArray<Pick<Root, 'id'>>,
  sectionWindow: boolean,
): void {
  const pageRootIds = pageRoots.map((r) => r.id);
  const available = `page roots: [${pageRootIds.join(', ')}]`;
  const refuse = (code: string, message: string): never => {
    throw new DomainError(code, `${message} (${available})`, available);
  };
  const rootProblem = (id: string): string | null =>
    pageRootIds.includes(id) ? null : `'${id}' is not a page root`;

  // 1. Single filters.
  if (include !== undefined && include.length === 0) {
    throw new DomainError('INVALID_INCLUDE_FILTER', 'include must not be an empty array');
  }
  if (entityTypes !== undefined && entityTypes.length === 0) {
    throw new DomainError('INVALID_ENTITY_TYPES_FILTER', 'entityTypes must not be an empty array');
  }
  if (slugs !== undefined && (slugs.length === 0 || slugs.some((s) => s.length === 0))) {
    throw new DomainError(
      'INVALID_SLUGS_FILTER',
      slugs.length === 0 ? 'slugs must not be an empty array' : 'slugs must not contain an empty element',
    );
  }
  if (roots !== undefined && roots.length === 0) refuse('INVALID_ROOTS_FILTER', 'roots must not be an empty array');
  refuseNonPageRoots(roots ?? [], pageRootIds);
  if (paths !== undefined && paths.length === 0) refuse('INVALID_PATHS_FILTER', 'paths must not be an empty array');
  for (const key of paths ?? []) {
    const parsed = splitPageKey(key);
    if (!parsed) {
      refuse('INVALID_PATHS_FILTER', `paths: '${key}' has no root prefix — expected a page's full key <rootId>/<relPath>`);
    }
    const problem = rootProblem(parsed!.rootId);
    if (problem) refuse('INVALID_PATHS_FILTER', `paths: '${key}': ${problem}`);
  }

  // 2. Combinations.
  const effectiveInclude = include ?? DEFAULT_INCLUDE;
  if (entityTypes !== undefined && !effectiveInclude.includes('entities')) {
    throw new DomainError('CONFLICTING_FILTERS', "entityTypes filter requires 'entities' in include");
  }
  if (slugs !== undefined) {
    // An entity's identity in the delta is the PAIR type + slug, so a bare slug
    // means something only once exactly one type is named.
    if (!effectiveInclude.includes('entities')) {
      throw new DomainError('CONFLICTING_FILTERS', "slugs filter requires 'entities' in include");
    }
    if (entityTypes === undefined || entityTypes.length !== 1) {
      throw new DomainError(
        'CONFLICTING_FILTERS',
        'slugs filter requires exactly one element in entityTypes — an entity is identified by type + slug',
      );
    }
  }
  if (paths !== undefined && !effectiveInclude.includes('pages')) {
    throw new DomainError('CONFLICTING_FILTERS', "paths filter requires 'pages' in include");
  }
  if (paths !== undefined && roots !== undefined) {
    throw new DomainError('CONFLICTING_FILTERS', 'paths and roots are mutually exclusive — pass one of them');
  }
  // A silent ignore would answer a different query than the one asked.
  if (sectionWindow && paths?.length !== 1) {
    throw new DomainError(
      'CONFLICTING_FILTERS',
      'sectionOffset / sectionLimit address the sections of ONE page — pass exactly one element in paths',
    );
  }
}
