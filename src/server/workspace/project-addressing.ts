/**
 * 2.1.167 — M31 `bblc0pf2` ("Krok dopuszczalności odczytu cudzego projektu")
 * and M43 `r7tzdg5b` (rule `project-addressing`, channel `internal`).
 *
 * The step of admissibility of reading another project of the workspace from
 * an agent turn, and the one executor of a read in the target project's
 * context every read tool of the turn shares. Only the `project-addressing`
 * path calls it, and only when `project` names a project other than the
 * current one; the release itself ({@link ProjectContextCache.releaseContext})
 * checks no admissibility, so its other consumers (M64 spec-project reads)
 * keep their rules.
 *
 * Order of the checks:
 *
 *  1. the current project has `cross-project-read`, else
 *     `PROJECT_READ_DENIED` without a list of projects;
 *  2. `project` is the `id` of a project of this workspace, else
 *     `PROJECT_NOT_IN_WORKSPACE`;
 *  3. the target project has the capability the tool requires — the one its
 *     server's mount depends on: `pages` for `reference-tools`, `entities` for
 *     `entity-tools` — else `PROJECT_READ_DENIED` with the `id`s of the
 *     workspace's projects that tool can read;
 *  4. the release of the target's context; a refusal is `PROJECT_NOT_READY`
 *     with the refusal state (`building`, `needs-activation`, `failed`,
 *     `disposed`).
 *
 * The target's capabilities come from the type copy in its project record,
 * expanded by the project-type registry — the project is not opened, not
 * activated and its disk is not read. A copy that disagrees with the
 * project's configuration fails its context build, so the release refuses
 * with `failed` anyway. The step does not branch on the project type: today
 * it admits every project of the workspace with the required capability
 * (a future model of project relations adds its condition here).
 *
 * The project-addressing codes are declared ONCE, here and in
 * `operations/error-codes.ts` (the exception of rule `error-code-once`, M43
 * `bpejzx03`): operations do not declare them, channels only map them.
 */
import { DomainError } from '../services/tags.js';
import { CROSS_PROJECT_READ_CAPABILITY_DECLARATION, type ProjectCapabilities } from '../project-types/capabilities.js';
import {
  ProjectContextReleasedError,
  type ContextReleaseRefusal,
  type ReleasedCall,
} from './context-cache.js';
import type { ProjectContext } from './project-context.js';
import type { ProjectRecord } from './types.js';

/** The capability that lets a project's agent turn read other projects of the workspace (M31 `z7kiyf02`). */
export const CROSS_PROJECT_READ = CROSS_PROJECT_READ_CAPABILITY_DECLARATION.name;

/** M31 `bblc0pf2`: the project-addressing codes — their only home. */
export const PROJECT_NOT_IN_WORKSPACE = 'PROJECT_NOT_IN_WORKSPACE';
export const PROJECT_READ_DENIED = 'PROJECT_READ_DENIED';
export const PROJECT_NOT_READY = 'PROJECT_NOT_READY';
export const PROJECT_BUILD_FAILED = 'PROJECT_BUILD_FAILED';

export type ProjectAddressingCode =
  | typeof PROJECT_NOT_IN_WORKSPACE
  | typeof PROJECT_READ_DENIED
  | typeof PROJECT_NOT_READY
  | typeof PROJECT_BUILD_FAILED;

/**
 * The capability a read tool requires of its target — the same one its
 * server's mount depends on (`reference-tools` → `pages`, `entity-tools` →
 * `entities`).
 */
export type RequiredReadCapability = 'pages' | 'entities';

/**
 * A refusal of the project-addressing path. `extra` is its remedy, carried
 * into the tool's error envelope next to `code` and `hint`: `projects` (the
 * ids the tool can read) on a target without the required capability,
 * `state` (the release's refusal state) on `PROJECT_NOT_READY`.
 */
export class ProjectAddressingError extends DomainError {
  constructor(
    code: ProjectAddressingCode,
    message: string,
    hint: string | undefined,
    readonly extra?: { projects?: string[]; state?: ContextReleaseRefusal },
  ) {
    super(code, message, hint);
    this.name = 'ProjectAddressingError';
  }
}

/** What the step and the executor read — each source per call, none waited for. */
export interface ProjectAddressingDeps {
  /** The current project of the turn. */
  currentProjectId: string;
  /** The current project's capability set, fixed for the life of its context. */
  currentCapabilities: ProjectCapabilities;
  /** The workspace's composition, read per call. */
  workspaceProjects: () => readonly Pick<ProjectRecord, 'id' | 'projectType'>[];
  /**
   * The capability set of the type a record's copy names, from the project-type
   * registry alone (`ProjectTypeRegistry.capabilitiesOfCopy`); `null` for a slug
   * the registry does not know.
   */
  capabilitiesOfCopy: (copyType: string | undefined) => ProjectCapabilities | null;
  /**
   * M31 `bblc0pf2`: another project's context for one call, without waiting
   * (`ProjectContextCache.withReleasedContext`). Absent ⇒ no context is ever
   * released (every admitted read answers `PROJECT_NOT_READY`).
   */
  withReleasedContext?: <T>(
    projectId: string,
    call: (ctx: ProjectContext, signal: AbortSignal) => Promise<T>,
  ) => Promise<ReleasedCall<T>>;
}

/** Where a read runs: the current project, or another project's released context. */
export type ReadTarget =
  | { foreign: false; projectId: string }
  | { foreign: true; projectId: string; context: ProjectContext; signal: AbortSignal };

const NOT_READY_HINT: Record<ContextReleaseRefusal, string> = {
  building: 'the project is queued or being built — try again later; this read does not wait for it',
  'needs-activation': 'the project needs activation: a person must open it; this read never activates it',
  failed: 'the build of the project failed — a person can open the project to see why',
  disposed: 'the context of the project was released while the call read it — try again',
};

/** `PROJECT_NOT_READY` with the release's refusal state. */
export function projectNotReady(projectId: string, state: ContextReleaseRefusal): ProjectAddressingError {
  return new ProjectAddressingError(
    PROJECT_NOT_READY,
    state === 'disposed'
      ? `the context of project '${projectId}' was released during the call (state: ${state})`
      : `project '${projectId}' is not ready (state: ${state})`,
    NOT_READY_HINT[state],
    { state },
  );
}

/** The ids of the workspace's projects whose type copy carries `required` — the projects the tool can read. */
export function projectsReadableBy(deps: ProjectAddressingDeps, required: RequiredReadCapability): string[] {
  return deps
    .workspaceProjects()
    .filter((p) => deps.capabilitiesOfCopy(p.projectType)?.has(required) === true)
    .map((p) => p.id);
}

/**
 * Steps 1–3 of the admissibility step for a `project` other than the current
 * one. Throws {@link ProjectAddressingError}; returns when the target may go
 * on to the release (step 4).
 */
export function admitProjectRead(
  deps: ProjectAddressingDeps,
  project: string,
  required: RequiredReadCapability,
): void {
  if (!deps.currentCapabilities.has(CROSS_PROJECT_READ)) {
    throw new ProjectAddressingError(
      PROJECT_READ_DENIED,
      `this project cannot read other projects of the workspace (its type has no '${CROSS_PROJECT_READ}')`,
      `omit \`project\` to read the current project '${deps.currentProjectId}'`,
    );
  }
  const projects = deps.workspaceProjects();
  const target = projects.find((p) => p.id === project);
  if (!target) {
    const ids = projects.map((p) => p.id);
    throw new ProjectAddressingError(
      PROJECT_NOT_IN_WORKSPACE,
      `project '${project}' is not a project of this workspace`,
      ids.length > 0 ? `available ids: ${ids.join(', ')}` : 'this workspace has no projects',
    );
  }
  if (deps.capabilitiesOfCopy(target.projectType)?.has(required) !== true) {
    const readable = projectsReadableBy(deps, required);
    throw new ProjectAddressingError(
      PROJECT_READ_DENIED,
      `this tool cannot read project '${project}': its type has no '${required}'`,
      readable.length > 0
        ? `projects this tool can read: ${readable.join(', ')}`
        : 'no project of this workspace can be read by this tool',
      { projects: readable },
    );
  }
}

/**
 * The executor of a read tool of the turn, shared by every read tool.
 *
 * - `project` absent or equal to the current project → `call` runs on the
 *   current project (`foreign: false`) — the same as no `project`;
 * - any other `project` → the admissibility step ({@link admitProjectRead}),
 *   then the release of the target's context for this one call, without
 *   waiting, building or activating, and `call` runs in that context
 *   (`foreign: true`). A refusal of the release, or the context released
 *   during the call, is `PROJECT_NOT_READY` with the refusal state — never a
 *   partial result and never a silent read of the current project.
 */
export async function readInProject<T>(
  deps: ProjectAddressingDeps,
  project: string | undefined,
  required: RequiredReadCapability,
  call: (target: ReadTarget) => Promise<T>,
): Promise<T> {
  if (project === undefined || project === deps.currentProjectId) {
    return call({ foreign: false, projectId: deps.currentProjectId });
  }
  admitProjectRead(deps, project, required);
  if (!deps.withReleasedContext) throw projectNotReady(project, 'building');
  let released: ReleasedCall<T>;
  try {
    released = await deps.withReleasedContext(project, (context, signal) =>
      call({ foreign: true, projectId: project, context, signal }),
    );
  } catch (err) {
    if (err instanceof ProjectContextReleasedError) throw projectNotReady(project, err.state);
    throw err;
  }
  if (released.state === 'ready') return released.value;
  // ASSUMPTION: a project of the workspace the cache holds no state for yet
  // (`null`: registered, not in the queue) is waiting for its build — `building`.
  throw projectNotReady(project, released.state ?? 'building');
}

/** The executor bound to one turn's deps — what the turn's read tools share. */
export interface CrossProjectReader {
  readonly currentProjectId: string;
  /** `true` when the current project's type has `cross-project-read` — the tools declare `project` only then. */
  readonly enabled: boolean;
  read<T>(project: string | undefined, required: RequiredReadCapability, call: (target: ReadTarget) => Promise<T>): Promise<T>;
}

export function createCrossProjectReader(deps: ProjectAddressingDeps): CrossProjectReader {
  return {
    currentProjectId: deps.currentProjectId,
    enabled: deps.currentCapabilities.has(CROSS_PROJECT_READ),
    read: (project, required, call) => readInProject(deps, project, required, call),
  };
}
