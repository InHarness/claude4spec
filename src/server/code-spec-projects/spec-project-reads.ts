/**
 * 2.1.95 — M64 Code Spec Projects: the owning core of the reads of the code
 * project's agent over its declared specification projects (M64 `ygpbjnpf`).
 * Class `read`, channel `internal` (the `code-tools` server,
 * `mcp/code-tools.ts`), effect none: none of them writes, activates or builds
 * anything, and none expands an embed.
 *
 * 2.1.121 (M64 `ygpbjnpf`): three agent reads, over RELEASED states only —
 * `get-spec-project-scope` (the releases and page roots of a spec project, also
 * rendered in `rest` for the brief window), `spec-project-release-diff`
 * (`toReleaseName: "current"` is `VALIDATION`) and `spec-project-release-show`
 * (the release is required, `VALIDATION` without it). Removed: the agent reads
 * of the spec project's briefs (`list_spec_project_briefs`,
 * `get_spec_project_brief`) — the module reads no briefs.
 *
 * ## Access first (all three, and the scope route)
 *
 * 2.2.8 (M64 `ygpbjnpf`, M77 `sk51nzdg`, `3wkpfj2n`): the first step is ONE
 * call of the access evaluation (`access/evaluate.ts`) of the cell
 * `releases:read` toward `specProject`, over the code project's relation
 * `access` as it is at the call — before the workspace and the status are
 * looked at. A refusal is `ACCESS_DENIED` (REST 403) with `{ level, cell,
 * target, hint }`; the hint names the `#spec-projects` card. The read is
 * decided by `releases:read` alone: an entry with only that cell (not
 * connected, M64 `88s95dfu`) still reads. `SPEC_PROJECT_NOT_DECLARED` is gone.
 * The loop's patch write ({@link specProjectWrite}) evaluates `patches:write`.
 *
 * ## The order of the further checks
 *
 *  1. the project is in the workspace, else `SPEC_PROJECT_UNAVAILABLE` (`not-in-workspace`);
 *  2. its status is `ready`, else `SPEC_PROJECT_UNAVAILABLE` with the status
 *     (`building`, `needs-activation`, `failed`, `no-releases`) — without
 *     waiting and without activation.
 *
 * A context released during the call ends every read with `SPEC_PROJECT_UNAVAILABLE`
 * and the status `disposed` (2.1.167, the release's refusal state, M31 `bblc0pf2`).
 *
 * ## No effects (M64 `nom564wa`)
 *
 * The statuses come from the read of the workspace's project states (the same
 * read as the list of specification projects); the release list, the roots,
 * the delta and the state at a release from the release of the spec project's
 * context for this one call (M31 `bblc0pf2`), which neither waits, nor builds,
 * nor activates, nor moves the queue. Every source is read at every call.
 *
 * ## The brief implementation loop (M65) — internal, not an operation
 *
 * The loop of a Codebase project still reads a brief of the spec project and
 * that project's current state for a brief without `to_release`
 * ({@link readSpecProjectBrief}, {@link specProjectStateShow}); neither is a
 * tool or an operation of this module any more. They go with the loop's move
 * to briefs in the code project.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  CodeSpecProjectStatus,
  SpecProjectScopeResponse,
  SpecProjectScopeRoot,
} from '../../shared/code-spec-projects.js';
import { CURRENT_RELEASE_NAME } from '../../shared/entities.js';
import type { BriefReadPayload, BriefService } from '../services/brief.js';
import {
  releaseDiffOperation,
  releaseListOperation,
  releaseShowOperation,
  resolveDiffRange,
  validateReleaseShowParams,
  type ReleaseDiffParams,
  type ReleaseOperationDeps,
  type ReleaseShowParams,
} from '../services/release-operations.js';
import type {
  CurrentStatePresence,
  CurrentStateSnapshot,
  MCPReleaseDiff,
  MCPSpecSnapshot,
  ReleasePresence,
} from '../mcp/release-tools/types.js';
import { projectCurrentStatePresence, projectCurrentStateShow } from '../mcp/release-tools/projection.js';
import {
  canonicalPageRelPath,
  pageStateSections,
  type ReleaseStateEntityRow,
  type ReleaseStatePageRow,
  type ReleaseStateRead,
  type ReleaseStateSection,
} from '../services/release-read.js';
import type { DiscoveryCore } from '../discovery/types.js';
import { isDiscoveryError } from '../discovery/errors.js';
import { listEntitiesAll } from '../discovery/index.js';
import { PageSource } from '../discovery/page-source.js';
import { MAX_LIMIT } from '../discovery/pagination.js';
import { mapBounded } from '../services/git.js';
import { DELTA_READ_CONCURRENCY } from '../services/git-two-state-delta.js';
import { PROJECTION_IDS, type ProjectionStatusRegistry } from '../services/projection-status.js';
import type { Root } from '../../shared/types.js';
import { DomainError } from '../services/tags.js';
import {
  ProjectContextReleasedError,
  type ContextReleaseRefusal,
  type ProjectBuildState,
  type ReleasedCall,
} from '../workspace/context-cache.js';
import type { ListCodeSpecProjectsInput } from './list-code-spec-projects.js';
import type { AccessConfig } from '../config.js';
import type { CellAction, CellMode } from '../../shared/project-types.js';
import { evaluateAccess } from '../access/evaluate.js';
import { accessDenied, relationHint, type AccessCell } from '../access/access-denied.js';
import { accessEntryStatus } from '../access/entry-status.js';
import { PAGES } from '../project-types/resolve.js';

/**
 * What the reads take from a spec project's released context: its releases and
 * page roots; for the M65 loop only, its briefs and its current state.
 */
export interface SpecProjectReadSource {
  release: ReleaseOperationDeps;
  /**
   * The M65 loop's brief read (not an operation of this module since 2.1.121).
   * Absent in a project whose type has no `briefs`.
   */
  briefs?: Pick<BriefService, 'getBrief' | 'rootDir'>;
  /**
   * 2.1.118 (`m64-requires-m39`) — the spec project's current state, read by
   * its M39 read core. 2.1.121: no agent read reaches it any more; only the
   * M65 loop's plan validator for a brief without `to_release`.
   */
  current?: SpecProjectCurrentSource;
  /**
   * 2.1.103 (M65 `q1eqh2kp`, `g6kq8zug`) — the writes a Codebase project calls
   * in the spec project: `create-patch` (a builder's deviation, 2.1.121 pinned
   * to a release, M23 `m23mcp01`) and `mark-brief-implemented` (only where the
   * project has briefs). The caller is not their owner. Absent on hand-built sources.
   */
  writes?: SpecProjectWriteSource;
}

/**
 * 2.1.118 — the spec project's files on disk as its M39 read core reads them
 * (M39 `fksou2gj`), through that core's fail-closed freshness gate
 * (`fli9lrpr`: a marked projection refuses with `INDEX_STALE`). No cache.
 */
export interface SpecProjectCurrentSource {
  /** The spec project's read core (`createDiscoveryCore`), gate included. */
  discovery: DiscoveryCore;
  /**
   * Every section of one page as it is on disk, without the agent's response
   * budget (`get_page_outline` cuts a long page or one with a large frontmatter
   * to a prefix): the rows `pageStateSections` builds from the page's text, as
   * `release_show` does at a release. Passes the core's freshness gate for
   * sections first (`INDEX_STALE`), as `get_page_outline` does; a page that is
   * gone refuses with `PAGE_NOT_FOUND`. See `currentPageSections`.
   */
  pageSections: (rootId: string, relPath: string) => Promise<ReleaseStateSection[]>;
  /** The spec project's active entity types — the default of `entityTypes`. */
  entityTypes: () => readonly string[];
  /** The UTF-8 byte length of an entity's file on disk; `null` when there is no file. */
  entityFileSize: (type: string, slug: string) => Promise<number | null>;
}

/** The spec project's own operations, as the loop calls them in that project. */
export interface SpecProjectWriteSource {
  /**
   * 2.1.121 (M23 `m23rel01`): `release` is a release NAME of the spec project; unknown → `RELEASE_NOT_FOUND`.
   * 2.2.20 (M23 `m23mcp01`): absent in a spec project without the subject `patches`.
   */
  createPatch?(input: { release: string; desc: string; patchKind: string; body: string; createdBy: string }): Promise<{ path: string }>;
  /** Absent in a spec project without the capability `briefs`. */
  markBriefImplemented?(path: string): Promise<void>;
}

/** Everything the three reads read — each source as it stands at the call, none waited for. */
export interface SpecProjectReadsDeps {
  /** The current (code) project's id — never a spec project of its own. */
  currentProjectId: string;
  /**
   * 2.2.8 (M77 `tz2eshcu`, `n9aokqj2`): the code project's relation `access`
   * as its config file holds it, read at every call (`per-operacja`) — a
   * change reaches the next call. Absent = no entry.
   */
  readAccess: () => AccessConfig | undefined;
  /**
   * 2.2.8 (M77 `v11xnvt3`, level 1): the code project's type modes toward
   * others. Default {@link CODE_PROJECT_SPEC_MODES} — the Codebase type's
   * modes of the two cells these operations evaluate.
   */
  typeOthers?: Readonly<Record<string, CellMode>>;
  /** The workspace's composition, read per call. */
  workspaceProjects: () => ListCodeSpecProjectsInput['workspaceProjects'];
  /** The read of the workspace's project states (M31 `m31ctx001`) — no request to any project. */
  states: () => ReadonlyMap<string, ProjectBuildState>;
  /** The name from the context of a READY project, without waiting; `null` otherwise. */
  readyName: (projectId: string) => string | null;
  /** 2.1.121: the number of releases from the context of a READY project, without waiting (status `no-releases`). */
  readyReleaseCount?: ListCodeSpecProjectsInput['readyReleaseCount'];
  capabilitiesOfCopy: ListCodeSpecProjectsInput['capabilitiesOfCopy'];
  /**
   * M31 `bblc0pf2`: the spec project's context for this one call — the READY
   * context's read source, or the build state (the call not run). Rejects with
   * `ProjectContextReleasedError` when the context leaves service mid-call.
   */
  withReleasedSource: <T>(
    projectId: string,
    call: (source: SpecProjectReadSource, signal: AbortSignal) => Promise<T>,
  ) => Promise<ReleasedCall<T>>;
}

/** A refusal of a spec-project read, with the field that is its remedy (`status`). */
export class SpecProjectReadError extends DomainError {
  constructor(
    code: string,
    message: string,
    hint: string | undefined,
    readonly extra?: Record<string, unknown>,
  ) {
    super(code, message, hint);
    this.name = 'SpecProjectReadError';
  }
}

export const GET_SPEC_PROJECT_SCOPE = 'get_spec_project_scope';
export const SPEC_PROJECT_RELEASE_DIFF = 'spec_project_release_diff';
export const SPEC_PROJECT_RELEASE_SHOW = 'spec_project_release_show';

// --- the gate --------------------------------------------------------------------

/**
 * 2.2.8 — the Codebase type's modes toward others of the two cells evaluated
 * here (`project-types/entries.ts`): both `pick`, so a target needs an entry.
 */
export const CODE_PROJECT_SPEC_MODES: Readonly<Record<string, CellMode>> = {
  'releases:read': 'pick',
  'patches:write': 'pick',
};

/** The cell a spec-project operation evaluates toward its target. */
type SpecProjectCell = { subject: 'releases'; action: Extract<CellAction, 'read'> } | { subject: 'patches'; action: Extract<CellAction, 'write'> };

const RELEASES_READ: SpecProjectCell = { subject: 'releases', action: 'read' };
const PATCHES_WRITE: SpecProjectCell = { subject: 'patches', action: 'write' };

/**
 * 2.2.8 (M64 `ygpbjnpf`, M77 `sk51nzdg`, `n9aokqj2`, `3wkpfj2n`) — ONE call of
 * the access evaluation of `cell` toward `specProject` (levels 1–3; the turn's
 * levels 4 and 5 decided the tool's presence), over the relation as it is now.
 * A refusal throws `ACCESS_DENIED`; a relation refusal's hint names the
 * `#spec-projects` card. The code project itself is no target: its own id is
 * refused at the relation level, as an entry for it is refused on write.
 */
function admitAccess(deps: SpecProjectReadsDeps, specProject: string, cell: SpecProjectCell): void {
  const name = `${cell.subject}:${cell.action}` as AccessCell;
  if (specProject === deps.currentProjectId) {
    throw accessDenied({
      level: 2,
      cell: name,
      target: specProject,
      message: `Project ${specProject} is this code project itself, not a spec project it has ${name} toward.`,
      hint: `Pass the id of another project; connect it on the #spec-projects card of this project's settings.`,
    });
  }
  const decision = evaluateAccess({
    source: {
      id: deps.currentProjectId,
      capabilities: new Set<string>(),
      others: deps.typeOthers ?? CODE_PROJECT_SPEC_MODES,
      access: deps.readAccess(),
    },
    toward: { kind: 'others', projectId: specProject },
    subject: cell.subject,
    action: cell.action,
    row: null,
    modifiers: null,
    mode: 'call',
  });
  if (decision.pass) return;
  if (decision.level === 2) {
    // The card that connects a spec project, whatever the cell.
    throw accessDenied({ level: 2, cell: name, target: specProject, hint: relationHint(specProject, 'spec-projects') });
  }
  throw decision.refusal;
}

/** The status of `specProject` (M64 `d6q5w2hz`), read now — the access relation's shared chain, subject `pages`, a release needed. */
function statusOf(deps: SpecProjectReadsDeps, specProject: string): CodeSpecProjectStatus {
  return accessEntryStatus(specProject, {
    workspaceProjects: deps.workspaceProjects(),
    states: deps.states(),
    capabilitiesOfCopy: deps.capabilitiesOfCopy,
    subject: PAGES,
    // Not known for any project ⇒ no release (2.1.121).
    readyReleaseCount: deps.readyReleaseCount ?? (() => null),
  });
}

/**
 * 2.1.167 (M64 `ygpbjnpf`): the status `SPEC_PROJECT_UNAVAILABLE` carries — a
 * status of the list, or the name of the release's refusal state (M31
 * `bblc0pf2`), `disposed` included.
 */
type UnavailableStatus = CodeSpecProjectStatus | ContextReleaseRefusal;

const UNAVAILABLE_HINT: Record<UnavailableStatus, string> = {
  'not-in-workspace': 'it is not a project of this workspace (any more); its access entry stays in the config file',
  'no-releases': 'the spec project has no release yet, or it is not a specification project (its type has no pages)',
  building: 'it is queued or being built — try again later; this read does not wait for it',
  // 2.1.116 (M64 `ygpbjnpf`, `nom564wa`): two paths activate a spec project —
  // a person opening it, or the workspace readiness (M31 `m06sqld7`).
  'needs-activation':
    'it needs activation: a person must open the project, or run the workspace readiness command `c4s wait-ready --cwd <home>`; this read never activates it',
  failed: 'its build failed — a person can open the project to see why',
  disposed: 'its context was released while the call read it — try again',
  ready: 'try again',
};

function unavailable(specProject: string, status: UnavailableStatus): SpecProjectReadError {
  return new SpecProjectReadError(
    'SPEC_PROJECT_UNAVAILABLE',
    status === 'disposed'
      ? `the context of spec project '${specProject}' was released during the call (status: ${status})`
      : `spec project '${specProject}' is not available (status: ${status})`,
    UNAVAILABLE_HINT[status],
    { status },
  );
}

/** The status read again after the release answered otherwise than ready (or let go mid-call). */
function statusNow(deps: SpecProjectReadsDeps, specProject: string): CodeSpecProjectStatus {
  const status = statusOf(deps, specProject);
  // The context just was not served: a fresh `ready` is the next build, not this call's.
  return status === 'ready' ? 'building' : status;
}

/**
 * Access (`releases:read`, or `patches:write` for the loop's patch) → in the
 * workspace → ready, in this order (M64 `ygpbjnpf`).
 */
function gate(deps: SpecProjectReadsDeps, specProject: string, cell: SpecProjectCell = RELEASES_READ): void {
  admitAccess(deps, specProject, cell);
  const status = statusOf(deps, specProject);
  if (status === 'not-in-workspace') throw unavailable(specProject, 'not-in-workspace');
  if (status !== 'ready') throw unavailable(specProject, status);
}

/**
 * One call over the spec project's released context; any other outcome is
 * `SPEC_PROJECT_UNAVAILABLE` — 2.1.167: with the release's refusal state as the
 * status when it refuses at the start (`building`, `needs-activation`,
 * `failed`), `disposed` when the context left service during the call.
 */
async function overReleased<T>(
  deps: SpecProjectReadsDeps,
  specProject: string,
  call: (source: SpecProjectReadSource, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  let out: ReleasedCall<T>;
  try {
    out = await deps.withReleasedSource(specProject, call);
  } catch (err) {
    if (err instanceof ProjectContextReleasedError) throw unavailable(specProject, err.state);
    throw err;
  }
  if (out.state !== 'ready') throw unavailable(specProject, out.state ?? statusNow(deps, specProject));
  return out.value;
}

// --- get_spec_project_scope (2.1.121) -----------------------------------------------

export interface GetSpecProjectScopeArgs {
  specProject: string;
  /** Earlier release of the window; `null` = the empty state. Together with `to` or not at all. */
  from?: string | null;
  /** Later release of the window. Together with `from` or not at all. */
  to?: string;
  limit?: number;
  offset?: number;
}

/** `"current"` names the live state, which a code project never reads (M64 `ygpbjnpf`). */
function refuseCurrent(field: string, value: unknown): void {
  if (value === CURRENT_RELEASE_NAME) {
    throw new DomainError(
      'VALIDATION',
      `${field}: "current" is not a release — a code project reads only released states of a spec project`,
      `take a release name from ${GET_SPEC_PROJECT_SCOPE}`,
    );
  }
}

/**
 * 2.1.121 (M64 `ygpbjnpf`, spec-operation `get-spec-project-scope`) —
 * `get_spec_project_scope`: `release_list` in the spec project's context (the
 * releases newest first, its `limit`/`offset` window and its refusals) and the
 * spec project's roots of kind `pages`, in registry order. With the
 * `from`/`to` pair each root carries `changedPages` from the light delta of
 * `release_diff` (`summaryOnly`, pages dimension, the root filter narrowed to
 * that root) and the answer carries `changedEntities` once. `from` alone or
 * `to` alone is `VALIDATION`, and so is `"current"` on either side; `from:
 * null` is the empty state. The answer never names a “from” release and never
 * tells how far an implementation has got.
 */
export async function getSpecProjectScope(
  deps: SpecProjectReadsDeps,
  args: GetSpecProjectScopeArgs,
): Promise<SpecProjectScopeResponse> {
  const { specProject } = args;
  const hasFrom = args.from !== undefined;
  const hasTo = args.to !== undefined;
  if (hasFrom !== hasTo) {
    throw new DomainError(
      'VALIDATION',
      `\`${hasFrom ? 'from' : 'to'}\` alone is not a window — pass both \`from\` and \`to\`, or neither`,
      'omit both for the releases and roots alone',
    );
  }
  if (hasFrom && args.from !== null && typeof args.from !== 'string') {
    throw new DomainError('VALIDATION', '`from` must be a release name or null');
  }
  if (hasTo && typeof args.to !== 'string') {
    throw new DomainError('VALIDATION', '`to` must be a release name');
  }
  refuseCurrent('from', args.from);
  refuseCurrent('to', args.to);
  gate(deps, specProject);
  return overReleased(deps, specProject, async (source) => {
    const { releases, total } = releaseListOperation(source.release, { limit: args.limit, offset: args.offset });
    const offset = typeof args.offset === 'number' ? args.offset : 0;
    const pageRoots = source.release.roots().map((r) => r.id);
    let roots: SpecProjectScopeRoot[] = pageRoots.map((rootId) => ({ rootId }));
    let changedEntities: number | undefined;
    if (hasFrom && hasTo) {
      const window = { fromReleaseName: args.from ?? null, toReleaseName: args.to as string };
      // The literals and the order of the window first, before any release name resolves.
      resolveDiffRange(window.fromReleaseName, window.toReleaseName);
      const entities = await releaseDiffOperation(source.release, { ...window, include: ['entities'], summaryOnly: true });
      changedEntities = entities.total?.entities ?? 0;
      roots = [];
      for (const rootId of pageRoots) {
        const pages = await releaseDiffOperation(source.release, {
          ...window,
          include: ['pages'],
          roots: [rootId],
          summaryOnly: true,
        });
        roots.push({ rootId, changedPages: pages.total?.pages ?? 0 });
      }
    }
    return {
      releases: releases.map((r) => ({ name: r.name, description: r.description ?? null, createdAt: r.createdAt })),
      total,
      hasMore: offset + releases.length < total,
      roots,
      ...(changedEntities !== undefined ? { changedEntities } : {}),
    };
  });
}

// --- the origin of a brief (2.1.121, M21 `m21srvct`) ----------------------------------

/** The origin `createBrief` validates — the frontmatter's `{ spec, from, to }`. */
export interface BriefOriginToValidate {
  spec: string;
  from: string | null;
  to: string;
}

/**
 * 2.1.121 (M21 `m21srvct`) — the validation of a brief's `origin` against the
 * attached specification, run by `createBrief` before the file is allocated:
 *
 *  1. the code project has `releases:read` toward the specification, which is
 *     in the workspace and ready — the same gate and the same refusals as the
 *     three reads (2.2.8: `ACCESS_DENIED`, then `SPEC_PROJECT_UNAVAILABLE` with
 *     the status);
 *  2. `to` and a non-null `from` are RELEASED releases of that specification
 *     (`RELEASE_NOT_FOUND`, `to` first) — `"current"` is not a release;
 *  3. `from` later than `to` on the specification's release axis →
 *     `BRIEF_WINDOW_REVERSED`.
 *
 * `from === to` (`BRIEF_SAME_RELEASE`) is settled by `createBrief` before this
 * runs, by name, without any read. `from: null` is the beginning of the
 * specification and precedes every release.
 */
export async function validateBriefOrigin(deps: SpecProjectReadsDeps, origin: BriefOriginToValidate): Promise<void> {
  refuseCurrent('origin.toReleaseName', origin.to);
  refuseCurrent('origin.fromReleaseName', origin.from);
  gate(deps, origin.spec);
  await overReleased(deps, origin.spec, async (source) => {
    const rank = source.release.releaseService.releaseRankByName();
    const hint = `take a release name from ${GET_SPEC_PROJECT_SCOPE} of spec project '${origin.spec}'`;
    const toRank = rank.get(origin.to);
    if (toRank === undefined) {
      throw new DomainError('RELEASE_NOT_FOUND', `release '${origin.to}' is not a released release of spec project '${origin.spec}'`, hint);
    }
    if (origin.from === null) return;
    const fromRank = rank.get(origin.from);
    if (fromRank === undefined) {
      throw new DomainError('RELEASE_NOT_FOUND', `release '${origin.from}' is not a released release of spec project '${origin.spec}'`, hint);
    }
    if (fromRank > toRank) {
      throw new DomainError(
        'BRIEF_WINDOW_REVERSED',
        `origin.fromReleaseName '${origin.from}' is later than origin.toReleaseName '${origin.to}' in spec project '${origin.spec}'`,
        'swap the two ends: `from` is the earlier release, `to` the later one',
      );
    }
  });
}

// --- the M65 loop's brief read (internal) ----------------------------------------------

export interface ReadSpecProjectBriefArgs {
  specProject: string;
  path: string;
  range?: { start: number; end: number };
}

/** `..`, a leading `/` or `\`, a drive letter — a path that is not relative to the briefs root. */
function lexicallyOutsideRoot(rel: string): boolean {
  if (rel.startsWith('/') || rel.startsWith('\\') || /^[A-Za-z]:/.test(rel)) return true;
  return rel.split(/[\\/]/).includes('..');
}

/** A path that, once its links are resolved, leaves the briefs root is no brief of it. */
async function assertInsideBriefsRoot(rootDir: string, rel: string): Promise<void> {
  let realRoot: string;
  let real: string;
  try {
    realRoot = await fs.realpath(rootDir);
    real = await fs.realpath(path.join(rootDir, rel));
  } catch {
    // Nothing to resolve: the read itself answers an unknown path (`BRIEF_NOT_FOUND`).
    return;
  }
  const inside = path.relative(realRoot, real);
  if (inside === '' || inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) {
    throw new DomainError('BRIEF_NOT_FOUND', `brief '${rel}' not found`, 'take the path of a brief of the spec project');
  }
}

/**
 * The M65 loop's read of one brief of a declared spec project: `get_brief` with
 * an explicit path, in the spec project's context, through the same gate as
 * the reads. A path lexically outside the briefs root is `INVALID_ARGUMENT`, one
 * leaving it through a link `BRIEF_NOT_FOUND`; both before the file is opened.
 * 2.1.121: internal only — the `get_spec_project_brief` tool and operation are
 * gone (M64 reads no briefs); the loop keeps this until it reads briefs of the
 * code project. 2.2.10: it answers the `get_brief` payload of the artifact read
 * contract (header, one view, `truncated`), never `body` or `content`.
 */
export async function readSpecProjectBrief(
  deps: SpecProjectReadsDeps,
  args: ReadSpecProjectBriefArgs,
): Promise<BriefReadPayload> {
  const rel = typeof args.path === 'string' ? args.path.trim() : '';
  if (rel === '' || lexicallyOutsideRoot(rel)) {
    throw new DomainError('INVALID_ARGUMENT', `path '${String(args.path)}' is not a path inside the briefs root`);
  }
  gate(deps, args.specProject);
  return overReleased(deps, args.specProject, async (source) => {
    if (!source.briefs) {
      throw new SpecProjectReadError('SPEC_PROJECT_UNAVAILABLE', `spec project '${args.specProject}' has no briefs`, undefined, {
        status: 'no-releases',
      });
    }
    await assertInsideBriefsRoot(source.briefs.rootDir, rel);
    return source.briefs.getBrief(rel, args.range !== undefined ? { range: args.range } : undefined);
  });
}

// --- spec_project_release_diff -------------------------------------------------------

export interface SpecProjectReleaseDiffArgs extends ReleaseDiffParams {
  specProject: string;
}

/**
 * `spec_project_release_diff`: `release_diff` in the spec project's context —
 * filters, windows and the truncation ladder are that record's; the delta as
 * recorded, no embed expanded. 2.1.121: `toReleaseName: "current"` is
 * `VALIDATION`; `fromReleaseName: null` (the empty state) stays. `truncationHint` cites release_diff's ladder and
 * adds this tool's name and `specProject`.
 */
export async function specProjectReleaseDiff(
  deps: SpecProjectReadsDeps,
  args: SpecProjectReleaseDiffArgs,
): Promise<MCPReleaseDiff> {
  const { specProject, ...params } = args;
  if (params.fromReleaseName !== null && typeof params.fromReleaseName !== 'string') {
    throw new DomainError('VALIDATION', '`fromReleaseName` must be a release name or null');
  }
  if (typeof params.toReleaseName !== 'string') {
    throw new DomainError('VALIDATION', '`toReleaseName` must be a release name');
  }
  // 2.1.121 (M64 `ygpbjnpf`): released states only — before any read.
  refuseCurrent('toReleaseName', params.toReleaseName);
  gate(deps, specProject);
  const diff = await overReleased(deps, specProject, async (source) => releaseDiffOperation(source.release, params));
  if (diff.truncationHint === undefined) return diff;
  return {
    ...diff,
    truncationHint: `${diff.truncationHint} (Call ${SPEC_PROJECT_RELEASE_DIFF} with specProject: "${specProject}" and the same parameters.)`,
  };
}

// --- spec_project_release_show -------------------------------------------------------

export interface SpecProjectReleaseShowArgs extends Omit<ReleaseShowParams, 'releaseName'> {
  specProject: string;
  /** A release of the spec project — required (2.1.121). */
  releaseName: string;
}

/**
 * 2.1.118 (M64 `ygpbjnpf`, spec-operation `spec-project-release-show`) —
 * `spec_project_release_show`: `release_show` in the spec project's context
 * (`releaseShowOperation`) — its filters, projections and refusals — through
 * the same gate as the other agent reads. 2.1.121: the release is required; a
 * call without it is `VALIDATION`, before any read (the current state of a spec
 * project is not reachable from a code project).
 *
 * `truncationHint` adds this tool's name and `specProject`.
 */
export async function specProjectReleaseShow(
  deps: SpecProjectReadsDeps,
  args: SpecProjectReleaseShowArgs,
): Promise<MCPSpecSnapshot | ReleasePresence> {
  const { specProject, releaseName } = args as { specProject: string; releaseName?: unknown };
  if (typeof releaseName !== 'string' || releaseName === '') {
    throw new DomainError(
      'VALIDATION',
      '`releaseName` is required — a code project reads a spec project only at one of its releases',
      `take a release name from ${GET_SPEC_PROJECT_SCOPE}`,
    );
  }
  // With a release the read is `release_show`'s: never a current-state shape.
  return (await specProjectStateShow(deps, args)) as MCPSpecSnapshot | ReleasePresence;
}

/** The internal read of {@link specProjectStateShow}: a release, or — for the M65 loop only — none. */
export interface SpecProjectStateShowArgs extends Omit<ReleaseShowParams, 'releaseName'> {
  specProject: string;
  /** A release of the spec project; omitted (or `null`) = its current state (M65 loop only). */
  releaseName?: string | null;
}

export type SpecProjectStateShowResult = MCPSpecSnapshot | ReleasePresence | CurrentStateSnapshot | CurrentStatePresence;

/**
 * The state read behind `spec_project_release_show`, kept for the M65 loop's
 * plan validator (`implementations/brief-spec-reads.ts`): with a release it is
 * `release_show`; without one it reads the spec project's CURRENT state by its
 * M39 read core (`release: null`, rows of the same shape, the same filter
 * refusals and `INDEX_STALE` from the core's freshness gate). 2.1.121: no tool
 * reaches the branch without a release.
 */
export async function specProjectStateShow(
  deps: SpecProjectReadsDeps,
  args: SpecProjectStateShowArgs,
): Promise<SpecProjectStateShowResult> {
  const { specProject, releaseName, ...params } = args;
  if (releaseName !== undefined && releaseName !== null && typeof releaseName !== 'string') {
    throw new DomainError('VALIDATION', '`releaseName` must be a release name');
  }
  // The same gate as the other agent reads.
  gate(deps, specProject);
  const shown = await overReleased(deps, specProject, async (source) =>
    typeof releaseName === 'string'
      ? releaseShowOperation(source.release, { ...params, releaseName })
      : currentStateShow(source, params),
  );
  if (shown.truncationHint === undefined) return shown;
  return {
    ...shown,
    truncationHint: `${shown.truncationHint} (Call ${SPEC_PROJECT_RELEASE_SHOW} with specProject: "${specProject}" and the same parameters, with that \`offset\`.)`,
  };
}

/** The no-release branch: validate as `release_show` does, read the current state, project it. */
async function currentStateShow(
  source: SpecProjectReadSource,
  params: Omit<ReleaseShowParams, 'releaseName'>,
): Promise<CurrentStateSnapshot | CurrentStatePresence> {
  const current = source.current;
  if (!current) {
    throw new DomainError('VALIDATION', 'the current state of this spec project is not readable', 'pass a release name');
  }
  const { opts, limit, offset } = validateReleaseShowParams(source.release, params);
  // Identification names pages only: no section read (and no page body) unless presence asks for sections.
  const state = await readCurrentState(current, source.release.roots(), opts, params.projection === 'presence');
  return params.projection === 'presence'
    ? projectCurrentStatePresence(state, opts, { limit, offset })
    : projectCurrentStateShow(state, opts, { limit, offset });
}

/** Safety stop of the page loop below, as `collectAll` in `discovery/index.ts`: a loop that never ends is a bug. */
const MAX_PAGES = 1000;

/**
 * Every page of one root from `list_pages`, page by page (`hasMore`), never past
 * a page that yields nothing nor past `MAX_PAGES` — the `collectAll` loop of
 * `discovery/index.ts`, asynchronous because `list_pages` is.
 */
async function listPagesAll(
  discovery: Pick<DiscoveryCore, 'listPages'>,
  rootId: string,
): Promise<Array<{ path: string; size: number }>> {
  const out: Array<{ path: string; size: number }> = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const listed = await discovery.listPages({ rootId, limit: MAX_LIMIT, offset: out.length });
    out.push(...listed.items);
    if (!listed.hasMore || listed.items.length === 0) return out;
  }
  return out;
}

/**
 * 2.1.118 — `SpecProjectCurrentSource.pageSections` over a project's page roots
 * on disk: the core's freshness gate for sections on the page's key (the gate
 * `get_page_outline` passes, `discovery/index.ts` `gated`), then the page's raw
 * text through the core's `PageSource` (`PAGE_NOT_FOUND` when it is gone) and
 * its rows from `pageStateSections` — every section, no response budget.
 */
export function currentPageSections(deps: {
  projectDir: string;
  roots: readonly Root[];
  projectionStatus?: Pick<ProjectionStatusRegistry, 'assertFresh'>;
}): SpecProjectCurrentSource['pageSections'] {
  const pages = new PageSource(deps.projectDir, deps.roots);
  return async (rootId, relPath) => {
    deps.projectionStatus?.assertFresh(PROJECTION_IDS.sections, `${rootId}:${relPath}`);
    return pageStateSections(await pages.read(rootId, relPath));
  };
}

/**
 * The current state of a spec project as its M39 read core answers it, in the
 * rows of `release_show`'s state read and over the same filters: pages from
 * `list_pages` (the files on disk, with their size); under the presence
 * projection each page's sections from `pageSections` — every heading of the
 * page with the size of its own body, the rows `release_show` builds at a
 * release, without the agent budget that cuts `get_page_outline`, through the
 * core's freshness gate for sections; entities from `list_entities` per type
 * (`listEntitiesAll`) with the size of their file. Identification names pages
 * only, so it reads no sections (`sections: []`). `list_entities` passes the
 * core's freshness gate too, so a projection marked stale ends the read with
 * `INDEX_STALE`. An entity the payload upgrade chain refuses is not in
 * `list_entities`, so it has no row here (`exists: false` under presence), as
 * in the list of entities.
 * ASSUMPTION:dev-0028 — the section rows are `release_show`'s (every heading,
 * `anchor: null` without an anchor, dev-0022; frontmatter and preamble are no
 * rows), unbudgeted; identification reads no sections.
 * ASSUMPTION:dev-0027 — an entity's `size` is its file's byte length on disk
 * and its `name` the row's `title` of `list_entities`.
 */
async function readCurrentState(
  current: SpecProjectCurrentSource,
  pageRoots: ReadonlyArray<{ id: string }>,
  opts: { include: readonly string[]; entityTypes?: readonly string[]; slugs?: readonly string[]; paths?: readonly string[] },
  withSections: boolean,
): Promise<Omit<ReleaseStateRead, 'release'>> {
  const pages: ReleaseStatePageRow[] = [];
  if (opts.include.includes('pages')) {
    // `paths` (already checked: each names a page root) narrows the read to its pages.
    const wanted = opts.paths?.map((key) => {
      const slash = key.indexOf('/');
      const rootId = key.slice(0, slash);
      return { rootId, path: canonicalPageRelPath(key.slice(slash + 1)) };
    });
    const rootIds = wanted ? [...new Set(wanted.map((w) => w.rootId))] : pageRoots.map((r) => r.id);
    const listed: Array<{ rootId: string; path: string; size: number }> = [];
    for (const rootId of rootIds) {
      for (const item of await listPagesAll(current.discovery, rootId)) {
        if (wanted && !wanted.some((w) => w.rootId === rootId && w.path === item.path)) continue;
        listed.push({ rootId, path: item.path, size: item.size });
      }
    }
    const rows = await mapBounded(listed, DELTA_READ_CONCURRENCY, async (item): Promise<ReleaseStatePageRow | null> => {
      if (!withSections) return { ...item, sections: [] };
      try {
        return { ...item, sections: await current.pageSections(item.rootId, item.path) };
      } catch (err) {
        // Gone between the listing and its read: no longer in the current state.
        if (isDiscoveryError(err) && err.code === 'PAGE_NOT_FOUND') return null;
        throw err;
      }
    });
    for (const row of rows) if (row) pages.push(row);
    pages.sort((a, b) => a.path.localeCompare(b.path) || a.rootId.localeCompare(b.rootId));
  }

  const entities: ReleaseStateEntityRow[] = [];
  if (opts.include.includes('entities')) {
    const active = current.entityTypes();
    // A type that is not active has no files to read — no rows, as in `release_show`.
    const types = opts.entityTypes ? opts.entityTypes.filter((t) => active.includes(t)) : [...active];
    for (const type of types) {
      for (const row of listEntitiesAll(current.discovery, { type })) {
        if (opts.slugs && !opts.slugs.includes(row.slug)) continue;
        const size = await current.entityFileSize(type, row.slug);
        if (size === null) continue;
        entities.push({ type, slug: row.slug, name: row.title, size });
      }
    }
    entities.sort((a, b) => a.type.localeCompare(b.type) || a.slug.localeCompare(b.slug));
  }
  return { entities, pages };
}

// --- the loop's writes (M65) -------------------------------------------------------

/**
 * 2.1.103 (M65 `q1eqh2kp`) — one write of the brief implementation loop in a
 * spec project, over its context released for this call. 2.2.8 (M23
 * `m23mcp01`): the gate evaluates `patches:write` toward `specProject` first
 * (`ACCESS_DENIED`), then the workspace and the readiness; the release is the
 * write's own check (`RELEASE_NOT_FOUND`). 2.2.20 (M23 `m23mcp01`): a spec
 * project whose type has no subject `patches` (e.g. Agent) has no
 * `createPatch` and ends with `SPEC_PROJECT_UNAVAILABLE`, in the same detail
 * shape as a project taking no writes of the loop.
 */
export async function specProjectWrite<T>(
  deps: SpecProjectReadsDeps,
  specProject: string,
  call: (writes: SpecProjectWriteSource & Required<Pick<SpecProjectWriteSource, 'createPatch'>>) => Promise<T>,
): Promise<T> {
  gate(deps, specProject, PATCHES_WRITE);
  return overReleased(deps, specProject, async (source) => {
    const writes = source.writes;
    if (!writes?.createPatch) {
      throw new SpecProjectReadError(
        'SPEC_PROJECT_UNAVAILABLE',
        writes
          ? `spec project '${specProject}' takes no patches (its type has no subject "patches")`
          : `spec project '${specProject}' takes no writes of the loop`,
        undefined,
        { status: 'no-releases' },
      );
    }
    const createPatch = writes.createPatch.bind(writes);
    return call({ ...writes, createPatch });
  });
}
