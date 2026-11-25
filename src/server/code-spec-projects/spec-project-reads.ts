/**
 * 2.1.95 — M64 Code Spec Projects: the owning core of the three reads of the
 * code project's agent over its declared specification projects (spec-operation
 * `list-spec-project-briefs`, `get-spec-project-brief`, `spec-project-release-diff`,
 * M64 `ygpbjnpf`). Class `read`, channel `internal` (the `code-tools` server,
 * `mcp/code-tools.ts`), effect none: none of them writes, activates or builds
 * anything, and none expands an embed.
 *
 * ## Declared (all three)
 *
 * `specProject` must be on `code.specProjects` after deduplication and without
 * the current project's id — the list of `listCodeSpecProjects`, in file order
 * — otherwise `SPEC_PROJECT_NOT_DECLARED` with the declared ids. The list has
 * no other refusal: every other state comes back as a group with its status.
 *
 * ## The order of the further checks (`get_spec_project_brief`, `spec_project_release_diff`)
 *
 *  1. the project is in the workspace, else `SPEC_PROJECT_UNAVAILABLE` (`not-in-workspace`);
 *  2. it is confirmed on this machine (M64 `2okosg8t`), else `SPEC_PROJECT_NOT_CONFIRMED`;
 *  3. its status is `ready`, else `SPEC_PROJECT_UNAVAILABLE` with the status —
 *     without waiting and without activation.
 *
 * A context released during the call ends both with `SPEC_PROJECT_UNAVAILABLE`.
 *
 * ## No effects (M64 `nom564wa`)
 *
 * The statuses come from the read of the workspace's project states (the same
 * read as the list of specification projects); the content of a brief and of
 * the delta from the release of the spec project's context for this one call
 * (M31 `bblc0pf2`), which neither waits, nor builds, nor activates, nor moves
 * the queue. The consents are read at every call, so a consent written during a
 * thread holds from the next call on.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { CodeSpecProjectRow, CodeSpecProjectStatus } from '../../shared/code-spec-projects.js';
import type { Brief } from '../../shared/entities.js';
import type { BriefListItem, BriefService } from '../services/brief.js';
import { releaseDiffOperation, type ReleaseDiffParams, type ReleaseOperationDeps } from '../services/release-operations.js';
import type { MCPReleaseDiff } from '../mcp/release-tools/types.js';
import { DEFAULT_LIMITS, paginate } from '../discovery/pagination.js';
import { DomainError } from '../services/tags.js';
import { ProjectContextReleasedError, type ProjectBuildState, type ReleasedCall } from '../workspace/context-cache.js';
import { listCodeSpecProjects, type ListCodeSpecProjectsInput } from './list-code-spec-projects.js';

/** What the reads take from a spec project's released context: its briefs and its release delta. */
export interface SpecProjectReadSource {
  briefs: Pick<BriefService, 'getBrief' | 'listBriefs' | 'rootDir'>;
  release: ReleaseOperationDeps;
  /**
   * 2.1.103 (M65 `q1eqh2kp`, `g6kq8zug`) — the two writes the brief
   * implementation loop of a Codebase project calls in the brief's project:
   * `create-patch` (a builder's deviation) and `mark-brief-implemented` (after
   * the last unit). The loop is their caller, not their owner. Absent on
   * hand-built sources.
   */
  writes?: SpecProjectWriteSource;
}

/** The spec project's own operations, as the loop calls them in that project. */
export interface SpecProjectWriteSource {
  createPatch(input: { brief: string; desc: string; patchKind: string; body: string; createdBy: string }): Promise<{ path: string }>;
  markBriefImplemented(path: string): Promise<void>;
}

/** Everything the three reads read — each source as it stands at the call, none waited for. */
export interface SpecProjectReadsDeps {
  /** The current (code) project's id — never a declared spec project. */
  currentProjectId: string;
  /** `code.specProjects` of the code project's config file, read per call (`per-operacja`). */
  readSpecProjects: () => readonly string[];
  /** The workspace's composition, read per call. */
  workspaceProjects: () => ListCodeSpecProjectsInput['workspaceProjects'];
  /** The read of the workspace's project states (M31 `m31ctx001`) — no request to any project. */
  states: () => ReadonlyMap<string, ProjectBuildState>;
  /** The name from the context of a READY project, without waiting; `null` otherwise. */
  readyName: (projectId: string) => string | null;
  capabilitiesOfCopy: ListCodeSpecProjectsInput['capabilitiesOfCopy'];
  /** The code project's stored consents (`confirmedSpecProjects`), read per call; none in a Run. */
  confirmedSpecProjects: () => readonly { id: string; path: string }[];
  /** A project's current path in the workspace view; `null` = not in the workspace. */
  currentPath: (projectId: string) => string | null;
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

/** A refusal of a spec-project read, with the fields that are its remedy (`status`, the declared ids). */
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

export const LIST_SPEC_PROJECT_BRIEFS = 'list_spec_project_briefs';
export const GET_SPEC_PROJECT_BRIEF = 'get_spec_project_brief';
export const SPEC_PROJECT_RELEASE_DIFF = 'spec_project_release_diff';

// --- the gate --------------------------------------------------------------------

/** The declared entries, as the list of specification projects reads them now. */
function declaredRows(deps: SpecProjectReadsDeps): CodeSpecProjectRow[] {
  return listCodeSpecProjects({
    currentProjectId: deps.currentProjectId,
    specProjects: deps.readSpecProjects(),
    workspaceProjects: deps.workspaceProjects(),
    states: deps.states(),
    readyName: deps.readyName,
    capabilitiesOfCopy: deps.capabilitiesOfCopy,
    confirmedSpecProjects: deps.confirmedSpecProjects(),
    currentPath: deps.currentPath,
  }).projects;
}

function notDeclared(specProject: string, rows: readonly CodeSpecProjectRow[]): SpecProjectReadError {
  const declared = rows.map((r) => r.id);
  return new SpecProjectReadError(
    'SPEC_PROJECT_NOT_DECLARED',
    `spec project '${specProject}' is not declared by this code project`,
    declared.length > 0
      ? `declared spec projects: ${declared.join(', ')} — pass one of them as specProject`
      : 'this code project declares no spec projects (its code.specProjects is empty)',
    { declaredSpecProjects: declared },
  );
}

function notConfirmed(specProject: string): SpecProjectReadError {
  return new SpecProjectReadError(
    'SPEC_PROJECT_NOT_CONFIRMED',
    `spec project '${specProject}' is not confirmed on this machine`,
    // ASSUMPTION:dev-0003 — the operation cannot tell a Run from a local turn
    // (no consents is the same state in both), so the one hint says both.
    "a person confirms it on the #spec-projects card of this code project's settings; in a Run there are no confirmations — they do not travel with the order",
  );
}

const UNAVAILABLE_HINT: Record<CodeSpecProjectStatus, string> = {
  'not-in-workspace': 'it is not a project of this workspace (any more); its entry stays in code.specProjects',
  'no-briefs': 'its project type has no briefs',
  building: 'it is queued or being built — try again later; this read does not wait for it',
  'needs-activation': 'it needs activation: a person must open the project; this read never activates it',
  failed: 'its build failed — a person can open the project to see why',
  ready: 'try again',
};

function unavailable(specProject: string, status: CodeSpecProjectStatus, released = false): SpecProjectReadError {
  return new SpecProjectReadError(
    'SPEC_PROJECT_UNAVAILABLE',
    released
      ? `the context of spec project '${specProject}' was released during the call (status: ${status})`
      : `spec project '${specProject}' is not available (status: ${status})`,
    released ? 'its context was released while the call read it — try again' : UNAVAILABLE_HINT[status],
    { status },
  );
}

/** The status read again after the release answered otherwise than ready (or let go mid-call). */
function statusNow(deps: SpecProjectReadsDeps, specProject: string): CodeSpecProjectStatus {
  const status = declaredRows(deps).find((r) => r.id === specProject)?.status ?? 'not-in-workspace';
  // The context just was not served: a fresh `ready` is the next build, not this call's.
  return status === 'ready' ? 'building' : status;
}

/** Declared → in the workspace → confirmed → ready, in this order (M64 `ygpbjnpf`). */
function gate(deps: SpecProjectReadsDeps, specProject: string): CodeSpecProjectRow {
  const rows = declaredRows(deps);
  const row = rows.find((r) => r.id === specProject);
  if (!row) throw notDeclared(specProject, rows);
  if (row.status === 'not-in-workspace') throw unavailable(specProject, 'not-in-workspace');
  if (!row.confirmed) throw notConfirmed(specProject);
  if (row.status !== 'ready') throw unavailable(specProject, row.status);
  return row;
}

/** One call over the spec project's released context; any other outcome is `SPEC_PROJECT_UNAVAILABLE`. */
async function overReleased<T>(
  deps: SpecProjectReadsDeps,
  specProject: string,
  call: (source: SpecProjectReadSource, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  let out: ReleasedCall<T>;
  try {
    out = await deps.withReleasedSource(specProject, call);
  } catch (err) {
    if (err instanceof ProjectContextReleasedError) throw unavailable(specProject, statusNow(deps, specProject), true);
    throw err;
  }
  if (out.state !== 'ready') throw unavailable(specProject, statusNow(deps, specProject));
  return out.value;
}

// --- list_spec_project_briefs --------------------------------------------------------

export interface ListSpecProjectBriefsArgs {
  specProject?: string;
  implemented?: boolean;
  limit?: number;
  offset?: number;
}

/** A brief row of the group: the row of `list_briefs` in the spec project, without the brief's content. */
export interface SpecProjectBriefRow {
  path: string;
  title: string | null;
  fromRelease: string | null;
  toRelease: string | null;
  implemented: boolean;
  generatedAt: string | null;
}

/** One group: `name`, `briefs`, `total` and `hasMore` only for a confirmed spec project read `ready`. */
export interface SpecProjectBriefsGroup {
  id: string;
  status: CodeSpecProjectStatus;
  confirmed: boolean;
  name?: string | null;
  briefs?: SpecProjectBriefRow[];
  total?: number;
  hasMore?: boolean;
  truncated?: true;
}

export interface ListSpecProjectBriefsResult {
  specProjects: SpecProjectBriefsGroup[];
  truncationHint?: string;
}

function isWindowValue(v: unknown, min: number): boolean {
  return typeof v === 'number' && Number.isInteger(v) && v >= min;
}

function briefRow(b: BriefListItem): SpecProjectBriefRow {
  return {
    path: b.path,
    title: b.title,
    fromRelease: b.fromRelease,
    toRelease: b.toRelease,
    implemented: b.implemented,
    generatedAt: b.generatedAt === '' ? null : b.generatedAt,
  };
}

/**
 * `list_spec_project_briefs`: one group per declared spec project in file order
 * (or the one named by `specProject`). A group of a project outside the
 * workspace, unconfirmed or not ready carries `id`, `status` and `confirmed`
 * only — a map of the state, not an error, also with `specProject` given and
 * when the context is released during the call. The order of the briefs and the
 * `implemented` filter are those of `list_briefs` in the spec project.
 * `limit` / `offset` work only with `specProject` (`VALIDATION` without it);
 * without it every group carries the first window at the default limit.
 */
export async function listSpecProjectBriefs(
  deps: SpecProjectReadsDeps,
  args: ListSpecProjectBriefsArgs,
): Promise<ListSpecProjectBriefsResult> {
  const one = args.specProject;
  if (one === undefined && (args.limit !== undefined || args.offset !== undefined)) {
    throw new DomainError(
      'VALIDATION',
      '`limit` and `offset` work only together with `specProject`',
      'pass `specProject` to page the briefs of one spec project, or omit `limit` / `offset`',
    );
  }
  if (args.limit !== undefined && !isWindowValue(args.limit, 1)) {
    throw new DomainError('VALIDATION', `limit must be a positive integer (got ${String(args.limit)})`, `omit it for the default of ${DEFAULT_LIMITS.listBriefs}`);
  }
  if (args.offset !== undefined && !isWindowValue(args.offset, 0)) {
    throw new DomainError('VALIDATION', `offset must be a non-negative integer (got ${String(args.offset)})`, 'omit it to start at 0');
  }
  if (args.implemented !== undefined && typeof args.implemented !== 'boolean') {
    throw new DomainError('VALIDATION', '`implemented` must be a boolean');
  }

  const rows = declaredRows(deps);
  let selected = rows;
  if (one !== undefined) {
    const row = rows.find((r) => r.id === one);
    if (!row) throw notDeclared(one, rows);
    selected = [row];
  }

  const hints: string[] = [];
  const groups: SpecProjectBriefsGroup[] = [];
  for (const row of selected) {
    const bare: SpecProjectBriefsGroup = { id: row.id, status: row.status, confirmed: row.confirmed };
    if (!row.confirmed || row.status !== 'ready') {
      groups.push(bare);
      continue;
    }
    let listed: ReleasedCall<BriefListItem[]>;
    try {
      listed = await deps.withReleasedSource(row.id, async (source) =>
        source.briefs.listBriefs(args.implemented !== undefined ? { implemented: args.implemented } : {}),
      );
    } catch (err) {
      // A source that answers with a status (`no-briefs`) is a group, not a refusal of the list.
      if (err instanceof SpecProjectReadError && typeof err.extra?.status === 'string') {
        groups.push({ ...bare, status: err.extra.status as SpecProjectBriefsGroup['status'] });
        continue;
      }
      if (!(err instanceof ProjectContextReleasedError)) throw err;
      groups.push({ ...bare, status: statusNow(deps, row.id) });
      continue;
    }
    if (listed.state !== 'ready') {
      groups.push({ ...bare, status: statusNow(deps, row.id) });
      continue;
    }
    const offset = args.offset ?? 0;
    const page = paginate(listed.value.map(briefRow), { limit: args.limit, offset }, DEFAULT_LIMITS.listBriefs);
    groups.push({
      ...bare,
      name: row.name,
      briefs: page.items,
      total: page.total,
      hasMore: page.hasMore,
      ...(page.truncated ? { truncated: true as const } : {}),
    });
    if (page.truncated) {
      hints.push(
        `the briefs of '${row.id}' were cut by the response budget — call ${LIST_SPEC_PROJECT_BRIEFS} with specProject: "${row.id}" and offset: ${offset + page.items.length}.`,
      );
    }
  }
  return { specProjects: groups, ...(hints.length > 0 ? { truncationHint: hints.join(' ') } : {}) };
}

// --- get_spec_project_brief --------------------------------------------------------

export interface GetSpecProjectBriefArgs {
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
    throw new DomainError('BRIEF_NOT_FOUND', `brief '${rel}' not found`, `take the path from ${LIST_SPEC_PROJECT_BRIEFS}`);
  }
}

/**
 * `get_spec_project_brief`: `get_brief` with an explicit path, in the spec
 * project's context — the same payload (path, frontmatter, body, content,
 * hash), the content as written, no embed expanded. A path lexically outside
 * the briefs root is `INVALID_ARGUMENT`, one leaving it through a link
 * `BRIEF_NOT_FOUND`; both before the file is opened. A response cut by the
 * budget points `truncationHint` at this tool, `specProject`, `path` and `range`.
 */
export async function getSpecProjectBrief(deps: SpecProjectReadsDeps, args: GetSpecProjectBriefArgs): Promise<Brief> {
  const rel = typeof args.path === 'string' ? args.path.trim() : '';
  if (rel === '' || lexicallyOutsideRoot(rel)) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `path '${String(args.path)}' is not a path inside the briefs root`,
      `use a path from the list of briefs: ${LIST_SPEC_PROJECT_BRIEFS} with specProject: "${String(args.specProject)}"`,
    );
  }
  gate(deps, args.specProject);
  const brief = await overReleased(deps, args.specProject, async (source) => {
    await assertInsideBriefsRoot(source.briefs.rootDir, rel);
    return source.briefs.getBrief(rel, args.range !== undefined ? { range: args.range } : undefined);
  });
  if (brief.truncationHint === undefined) return brief;
  return {
    ...brief,
    truncationHint: `${brief.truncationHint} Call ${GET_SPEC_PROJECT_BRIEF} with specProject: "${args.specProject}", path: "${rel}" and \`range\`.`,
  };
}

// --- spec_project_release_diff -------------------------------------------------------

export interface SpecProjectReleaseDiffArgs extends ReleaseDiffParams {
  specProject: string;
}

/**
 * `spec_project_release_diff`: `release_diff` in the spec project's context —
 * filters, windows and the truncation ladder are that record's; the delta as
 * recorded, no embed expanded. `truncationHint` cites release_diff's ladder and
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
    throw new DomainError('VALIDATION', '`toReleaseName` must be a release name or "current"');
  }
  gate(deps, specProject);
  const diff = await overReleased(deps, specProject, async (source) => releaseDiffOperation(source.release, params));
  if (diff.truncationHint === undefined) return diff;
  return {
    ...diff,
    truncationHint: `${diff.truncationHint} (Call ${SPEC_PROJECT_RELEASE_DIFF} with specProject: "${specProject}" and the same parameters.)`,
  };
}

// --- the loop's writes (M65) -------------------------------------------------------

/**
 * 2.1.103 (M65 `q1eqh2kp`) — one write of the brief implementation loop in a
 * declared spec project, through the same gate as the reads (declared → in the
 * workspace → confirmed → ready) and over its context released for this call.
 */
export async function specProjectWrite<T>(
  deps: SpecProjectReadsDeps,
  specProject: string,
  call: (writes: SpecProjectWriteSource) => Promise<T>,
): Promise<T> {
  gate(deps, specProject);
  return overReleased(deps, specProject, async (source) => {
    if (!source.writes) {
      throw new SpecProjectReadError('SPEC_PROJECT_UNAVAILABLE', `spec project '${specProject}' takes no writes of the loop`, undefined, {
        status: 'no-briefs',
      });
    }
    return call(source.writes);
  });
}
