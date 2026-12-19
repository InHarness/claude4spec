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
 * Order of the checks (2.2.8, M31 `bblc0pf2`, M77 `v11xnvt3` / `3wkpfj2n`):
 *
 *  1. ONE access evaluation in `call` mode (`access/evaluate.ts`, levels 1–5)
 *     of the tool's cell toward the target — `pages:read` for the page reads,
 *     `entities:read` for the entity reads and for `find_references` /
 *     `list_tags`, which need the target's entities — else `ACCESS_DENIED`
 *     with `{ level, cell, target, hint }`. A target lacking the subject is
 *     level 3 of that evaluation (`access/target-level.ts`); there is no
 *     separate capability check and no list of readable projects;
 *  2. `project` is the `id` of a project of this workspace, else
 *     `PROJECT_NOT_IN_WORKSPACE`;
 *  3. the release of the target's context; a refusal is `PROJECT_NOT_READY`
 *     with the refusal state (`building`, `needs-activation`, `failed`,
 *     `disposed`).
 *
 * The target's subjects level 3 checks come from the type copy in its
 * project record, expanded by the project-type registry — the project is not
 * opened, not activated and its disk is not read. A copy that disagrees with
 * the project's configuration fails its context build, so the release
 * refuses with `failed` anyway. The step does not branch on the project type.
 * The relation (level 2) is read from the current project's config at every
 * call, so a change made in settings reaches the next call of a running
 * thread (M77 `n9aokqj2`).
 *
 * Only the `internal` channel calls the step. The external MCP channel reads
 * another project with the semantics of the connection's posture and does
 * not evaluate a parameter naming another project (M77 `nwxg2305`).
 *
 * 2.1.193 — the second variant of the rule, the work dispatch (M31
 * `bblc0pf2` "Krok dopuszczalności zlecenia pracy", M43 `cvxpoeqm`)
 * ({@link dispatchInProject}); the steps above are the read variant only:
 *
 *  1. evaluates nothing — the dispatching operation evaluated the cell of its
 *     target parameter before calling the step, and the owner of the work
 *     checks its own conditions once it accepts the dispatch;
 *  2. as in the read: `PROJECT_NOT_IN_WORKSPACE`;
 *  3. the release; a refusal with `building` waits for the end of the build
 *     without moving the project in the queue, activating it or retrying a
 *     failed build, then releases again; `needs-activation`, `failed` or
 *     `disposed` is `PROJECT_NOT_READY` with that state.
 *
 * A turn dispatched with `project` gets its context from
 * {@link withContextForDelegatedTurn}: point 2, then the release without
 * waiting, building or activating. It evaluates nothing itself: the
 * dispatcher (M46) evaluates `threads:dispatch` toward the target first.
 *
 * The project-addressing codes are declared ONCE, here and in
 * `operations/error-codes.ts` (the exception of rule `error-code-once`, M43
 * `bpejzx03`): operations do not declare them, channels only map them.
 */
import { DomainError } from '../services/tags.js';
import type { ProjectCapabilities } from '../project-types/capabilities.js';
import type { CellMode } from '../../shared/project-types.js';
import type { AccessConfig } from '../config.js';
import {
  evaluateAccess,
  evaluateOperationCall,
  passTargetLevel,
  type AccessSource,
  type TargetLevelCheck,
} from '../access/evaluate.js';
import { hostSubjectRegistry } from '../project-types/capabilities.js';
import { targetLevelCheck } from '../access/target-level.js';
import type { RowCells } from '../services/context-types/row.js';
import type { TurnCellFilter } from '../access/turn-modifiers.js';
import {
  ProjectContextReleasedError,
  type BuildEndOutcome,
  type ContextReleaseRefusal,
  type ReleasedCall,
} from './context-cache.js';
import type { ProjectContext } from './project-context.js';
import type { ProjectRecord } from './types.js';

/** M31 `bblc0pf2`: the project-addressing codes — their only home. */
export const PROJECT_NOT_IN_WORKSPACE = 'PROJECT_NOT_IN_WORKSPACE';
export const PROJECT_NOT_READY = 'PROJECT_NOT_READY';
export const PROJECT_BUILD_FAILED = 'PROJECT_BUILD_FAILED';

export type ProjectAddressingCode =
  | typeof PROJECT_NOT_IN_WORKSPACE
  | typeof PROJECT_NOT_READY
  | typeof PROJECT_BUILD_FAILED;

/**
 * The subject of a read tool's cell toward the target (action `read`):
 * `pages` for the page reads of `reference-tools`, `entities` for the reads of
 * `entity-tools` and for `find_references` / `list_tags` (M31 `bblc0pf2`).
 */
export type ReadSubject = 'pages' | 'entities';

/**
 * A refusal of the project-addressing path. `extra` is its remedy, carried
 * into the tool's error envelope next to `code` and `hint`: `state` (the
 * release's refusal state) on `PROJECT_NOT_READY`.
 */
export class ProjectAddressingError extends DomainError {
  constructor(
    code: ProjectAddressingCode,
    message: string,
    hint: string | undefined,
    readonly extra?: { state?: ContextReleaseRefusal },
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
  /**
   * 2.2.8 (M77 `9ck78djl`, level 1): the current project type's modes toward
   * other projects. Absent = none — every read toward another project is
   * refused at level 1.
   */
  currentOthers?: Readonly<Record<string, CellMode>>;
  /**
   * 2.2.8 (M77 `tz2eshcu`, level 2): reads the current project's relation
   * (`config.access`) as it is NOW — once per evaluated call, never a
   * snapshot. Absent = no entries.
   */
  readAccess?: () => AccessConfig | undefined;
  /**
   * 2.2.8 (M77 `v11xnvt3`, level 3): the target level. Default: the target's
   * subjects and switches from the type copy of its record
   * (`capabilitiesOfCopy`), judged by `access/target-level.ts`.
   */
  targetCheck?: TargetLevelCheck;
  /**
   * 2.2.8 (levels 4 and 5): the turn's row cells and modifier filter. Absent
   * (`null`): the levels are those the turn's declaration of `project` already
   * passed — presence evaluates levels 1, 4 and 5, which do not depend on the
   * target, so a read whose `project` the turn declares passes them (M77
   * `n9aokqj2`).
   */
  row?: RowCells | null;
  modifiers?: TurnCellFilter | null;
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
  /**
   * 2.1.193 (M31 `bblc0pf2`, the work-dispatch variant): wait for the end of
   * another project's build without moving it in the queue, activating it or
   * retrying a failed build (`ProjectContextCache.awaitBuildEnd`). Absent ⇒
   * the dispatch variant cannot wait, and a project in build answers
   * `PROJECT_NOT_READY` with `building`.
   */
  awaitBuildEnd?: (projectId: string) => Promise<BuildEndOutcome>;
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

/** 2.1.193: `PROJECT_NOT_IN_WORKSPACE` naming the workspace's ids. */
function notInWorkspace(deps: Pick<ProjectAddressingDeps, 'workspaceProjects'>, project: string): ProjectAddressingError {
  const ids = deps.workspaceProjects().map((p) => p.id);
  return new ProjectAddressingError(
    PROJECT_NOT_IN_WORKSPACE,
    `project '${project}' is not a project of this workspace`,
    ids.length > 0 ? `available ids: ${ids.join(', ')}` : 'this workspace has no projects',
  );
}

/** 2.1.193 (M31 `bblc0pf2`, point 2 of either variant): `project` is the `id` of a project of this workspace. */
function requireWorkspaceProject(deps: Pick<ProjectAddressingDeps, 'workspaceProjects'>, project: string): void {
  if (!deps.workspaceProjects().some((p) => p.id === project)) throw notInWorkspace(deps, project);
}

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

/** The current project as the access evaluation sees it, with its relation as it is now. */
function accessSourceOf(deps: ProjectAddressingDeps): AccessSource {
  const access = deps.readAccess?.();
  return {
    id: deps.currentProjectId,
    capabilities: deps.currentCapabilities,
    others: deps.currentOthers ?? {},
    ...(access ? { access } : {}),
  };
}

/**
 * The default level 3: the target's subjects from the type copy of its
 * record; a target outside the workspace, or with a copy the registry does
 * not know, passes — its absence is step 2, its unknown type the release's
 * `failed`.
 */
function defaultTargetCheck(deps: ProjectAddressingDeps): TargetLevelCheck {
  return targetLevelCheck((id) => {
    const record = deps.workspaceProjects().find((p) => p.id === id);
    if (!record) return null;
    const capabilities = deps.capabilitiesOfCopy(record.projectType);
    return capabilities ? { capabilities } : null;
  });
}

/** Does the current project's type have `subject:read` toward others at all (level 1)? */
function readsOthersAtAll(deps: ProjectAddressingDeps): boolean {
  const others = deps.currentOthers ?? {};
  return (['pages', 'entities'] as const).some((s) => (others[`${s}:read`] ?? 'none') !== 'none');
}

/**
 * Steps 1–2 of the admissibility step for a `project` other than the current
 * one: one access evaluation in `call` mode of `subject:read` toward the
 * target (else `ACCESS_DENIED`), then membership of the workspace (else
 * `PROJECT_NOT_IN_WORKSPACE`). Returns when the target may go on to the
 * release (step 3).
 */
export function admitProjectRead(deps: ProjectAddressingDeps, project: string, subject: ReadSubject): void {
  const decision = evaluateAccess({
    source: accessSourceOf(deps),
    toward: { kind: 'others', projectId: project },
    subject,
    action: 'read',
    row: deps.row ?? null,
    modifiers: deps.modifiers ?? null,
    mode: 'call',
    targetCheck: deps.targetCheck ?? defaultTargetCheck(deps),
  });
  if (!decision.pass) throw decision.refusal;
  requireWorkspaceProject(deps, project);
}

/**
 * The executor of a read tool of the turn, shared by every read tool.
 *
 * - `project` absent or equal to the current project → `call` runs on the
 *   current project (`foreign: false`) — the same as no `project`;
 * - any other `project` → steps 1–2 of the admissibility step
 *   ({@link admitProjectRead}: `ACCESS_DENIED`, `PROJECT_NOT_IN_WORKSPACE`),
 *   then the release of the target's context for this one call, without
 *   waiting, building or activating, and `call` runs in that context
 *   (`foreign: true`). A refusal of the release, or the context released
 *   during the call, is `PROJECT_NOT_READY` with the refusal state — never a
 *   partial result and never a silent read of the current project.
 */
export async function readInProject<T>(
  deps: ProjectAddressingDeps,
  project: string | undefined,
  subject: ReadSubject,
  call: (target: ReadTarget) => Promise<T>,
): Promise<T> {
  if (project === undefined || project === deps.currentProjectId) {
    return call({ foreign: false, projectId: deps.currentProjectId });
  }
  admitProjectRead(deps, project, subject);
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

/**
 * 2.2.8 (M46 `tr4ndisp` step 1, `dk7owafc`; M77 `v11xnvt3`, `n9aokqj2`; brief
 * §5.4) — the turn's levels 4 and 5 for a call evaluated on its behalf: its
 * row cells and its modifier filter (`TurnCellGate.access`). `null` = the
 * level is not asked.
 */
export interface DispatchTurnLevels {
  readonly row: RowCells | null;
  readonly modifiers: TurnCellFilter | null;
}

/**
 * 2.2.8 (M46 `tr4ndisp` step 1, `dk7owafc`; M31 `bblc0pf2` "Wydanie kontekstu
 * dla zlecenia tury") — the permission of a dispatch toward another project:
 * ONE access evaluation in `call` mode (levels 1–5) of `subject:dispatch`
 * toward the target, else `ACCESS_DENIED` with `{ level, cell, target, hint }`.
 * Level 3 is the target's dispatch value (`access/target-level.ts`), read from
 * the type copy of its record. The dispatching operation calls it BEFORE the
 * release of the target's context, which evaluates nothing itself; it runs on
 * every call naming another project, a continuation included.
 */
export function admitProjectDispatch(
  deps: ProjectAddressingDeps,
  project: string,
  subject: 'threads' | 'consultations',
  turn?: DispatchTurnLevels,
): void {
  const decision = evaluateAccess({
    source: accessSourceOf(deps),
    toward: { kind: 'others', projectId: project },
    subject,
    action: 'dispatch',
    row: turn ? turn.row : (deps.row ?? null),
    modifiers: turn ? turn.modifiers : (deps.modifiers ?? null),
    mode: 'call',
    targetCheck: deps.targetCheck ?? defaultTargetCheck(deps),
  });
  if (!decision.pass) throw decision.refusal;
}

/**
 * 2.2.8 (M11 `c9fiknse`; M77 `v11xnvt3`, `3wkpfj2n`, `q7663nq1`; brief §5.5) —
 * the permission of a consultation (`ask`) toward a peer, the FIRST refusal of
 * the consultation: ONE access evaluation in `call` mode of
 * `consultations:dispatch` toward the peer, else `ACCESS_DENIED` with
 * `{ level, cell, target, hint }` — a `deny` entry of the relation is level 2.
 * Only then the peer's create-thread route refuses a registry without a
 * `Wejście: konsultacja` value with its owner's `PROJECT_WITHOUT_CONSULTATION`
 * (a condition of the target that is not a level, M77 `3wkpfj2n`), so the
 * target level asks nothing here: the subject `consultations` is in every
 * type, and the consultation value stays the peer's refusal.
 *
 * A peer outside the caller's workspace (addressed by `workspace` or
 * `server`) has no relation entry: the source is evaluated without `access`,
 * so the mode of the cell in the caller's project type decides. A peer equal
 * to the current project, inside its workspace, is not a consultation toward
 * another project and is not evaluated.
 */
export function admitProjectConsultation(
  deps: ProjectAddressingDeps,
  project: string,
  turn?: DispatchTurnLevels,
  options: { readonly outsideWorkspace?: boolean } = {},
): void {
  const outside = options.outsideWorkspace === true;
  if (!outside && project === deps.currentProjectId) return;
  const own = accessSourceOf(deps);
  // Outside the workspace: no relation entry, and the peer is never the project
  // itself even when its id coincides with the current one.
  const source: AccessSource = outside ? { id: '', capabilities: own.capabilities, others: own.others } : own;
  const decision = evaluateAccess({
    source,
    toward: { kind: 'others', projectId: project },
    subject: 'consultations',
    action: 'dispatch',
    row: turn ? turn.row : (deps.row ?? null),
    modifiers: turn ? turn.modifiers : (deps.modifiers ?? null),
    mode: 'call',
    targetCheck: passTargetLevel,
  });
  if (!decision.pass) throw decision.refusal;
}

/**
 * 2.2.8 (M55 `7bo43wak`, `fvmgyimv`; M77 `n9aokqj2`, `3wkpfj2n`; brief §10.1) —
 * the call check of an operation's target parameters: ONE access evaluation in
 * `call` mode (`evaluateOperationCall`, levels 1–5 per target parameter that
 * names another project) over the operation's record, else `ACCESS_DENIED`
 * with `{ level, cell, target, hint }`. `run_remote` calls it before any step
 * of its run, so a refusal leaves no start commit and no registry row:
 * `workflow` → `workflow:dispatch` toward the Workflow project, `projectId` →
 * `workflow-runs:dispatch` toward a Remote Run project other than the turn's.
 * The source carries the subjects every type has (the turn's presence
 * source does too), so a workspace-scope own cell is judged on the row and
 * the modifiers alone.
 */
export function admitProjectOperationCall(
  deps: ProjectAddressingDeps,
  operation: string,
  args: Readonly<Record<string, unknown>>,
  turn?: DispatchTurnLevels,
): void {
  const own = accessSourceOf(deps);
  const source: AccessSource = {
    ...own,
    capabilities: new Set<string>([...own.capabilities, ...hostSubjectRegistry().inEveryType()]),
  };
  const decision = evaluateOperationCall(operation, args, {
    source,
    row: turn ? turn.row : (deps.row ?? null),
    modifiers: turn ? turn.modifiers : (deps.modifiers ?? null),
    targetCheck: deps.targetCheck ?? defaultTargetCheck(deps),
  });
  if (!decision.pass) throw decision.refusal;
}

/** Where dispatched work runs: the current project, or the target's released context. */
export type DispatchTarget = ReadTarget;

/**
 * 2.1.193 — M31 `bblc0pf2` ("Krok dopuszczalności zlecenia pracy") and M43
 * `cvxpoeqm` (the dispatch variant of rule `project-addressing`).
 *
 * The executor of a tool that dispatches work in a project (or reads the state
 * of the work it dispatched):
 *
 * - `project` absent or equal to the current project → `call` runs on the
 *   current project (`foreign: false`);
 * - point 1 evaluates nothing: the dispatching operation evaluated the cell
 *   of its target parameter toward the target before it called the step, and
 *   the owner of the work checks its conditions once it accepts the dispatch;
 * - point 2: `project` is the `id` of a project of this workspace, else
 *   `PROJECT_NOT_IN_WORKSPACE`;
 * - point 3: the release of the target's context. A refusal with `building`
 *   waits for the end of the build (no move in the queue, no retry of a failed
 *   build) and calls the release again; `needs-activation`, `failed` or
 *   `disposed` is `PROJECT_NOT_READY` with that state. A project removed while
 *   waited for is `PROJECT_NOT_IN_WORKSPACE`.
 *
 * The target is never activated: the activation runs the Init flow, which
 * writes in that project's directory — an act of a person.
 *
 * Callers: exposed as {@link CrossProjectReader.dispatch}. Its consumers are
 * the dispatching tools owned by other modules — the dispatch of a run with
 * `project` (M66) and the read of a
 * dispatched work's state; until they land the primitive has no production
 * caller (the server owner declares `project` on its tool and calls it).
 */
export async function dispatchInProject<T>(
  deps: ProjectAddressingDeps,
  project: string | undefined,
  call: (target: DispatchTarget) => Promise<T>,
): Promise<T> {
  if (project === undefined || project === deps.currentProjectId) {
    return call({ foreign: false, projectId: deps.currentProjectId });
  }
  requireWorkspaceProject(deps, project);
  if (!deps.withReleasedContext) throw projectNotReady(project, 'building');
  for (;;) {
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
    // ASSUMPTION: as in the read, a project of the workspace the cache holds no
    // state for yet (`null`) is waiting for its build — `building`.
    const state = released.state ?? 'building';
    if (state !== 'building') throw projectNotReady(project, state);
    if (!deps.awaitBuildEnd) throw projectNotReady(project, 'building');
    const outcome = await deps.awaitBuildEnd(project);
    if (!deps.workspaceProjects().some((p) => p.id === project)) throw notInWorkspace(deps, project);
    // `removed` for a project still in the workspace: the cache holds no entry
    // for it yet (registered, not handed to the cache), so there is no build to
    // wait for — it stays `building`, never `PROJECT_NOT_IN_WORKSPACE`.
    if (outcome === 'removed') throw projectNotReady(project, 'building');
  }
}

/**
 * 2.1.193 — M31 `bblc0pf2` ("Wydanie kontekstu dla zlecenia tury").
 *
 * The release of the target's context for a turn dispatched with `project`
 * (M46 `4sbakmtp`): `project` is the `id` of a project of this workspace, else
 * `PROJECT_NOT_IN_WORKSPACE`; then the release, without waiting, building or
 * activating — a refusal is `PROJECT_NOT_READY` with the refusal state, the
 * context released during the call `PROJECT_NOT_READY` with `disposed`. The
 * path does not call the admissibility step of a read and evaluates nothing
 * itself: the dispatch is not a read, and the dispatcher (M46 `tr4ndisp`)
 * evaluates `threads:dispatch` toward the target before the release.
 *
 * Callers: exposed as {@link CrossProjectReader.forDelegatedTurn}; its
 * consumer is `runTransagent` with `project` (M46 `4sbakmtp`), owned by the
 * M46 transagent server — until it
 * lands the primitive has no production caller.
 */
export async function withContextForDelegatedTurn<T>(
  deps: Pick<ProjectAddressingDeps, 'workspaceProjects' | 'withReleasedContext'>,
  project: string,
  call: (context: ProjectContext, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  requireWorkspaceProject(deps, project);
  if (!deps.withReleasedContext) throw projectNotReady(project, 'building');
  let released: ReleasedCall<T>;
  try {
    released = await deps.withReleasedContext(project, call);
  } catch (err) {
    if (err instanceof ProjectContextReleasedError) throw projectNotReady(project, err.state);
    throw err;
  }
  if (released.state === 'ready') return released.value;
  throw projectNotReady(project, released.state ?? 'building');
}

/** The executor bound to one turn's deps — what the turn's read tools share. */
export interface CrossProjectReader {
  readonly currentProjectId: string;
  /**
   * 2.2.8: `true` when the current project's type has `pages:read` or
   * `entities:read` toward others in a mode other than `none` (level 1). Whether
   * a turn declares `project` is presence evaluation's (`gateServerByCells`).
   */
  readonly enabled: boolean;
  read<T>(project: string | undefined, subject: ReadSubject, call: (target: ReadTarget) => Promise<T>): Promise<T>;
  /**
   * 2.1.193 (M43 `cvxpoeqm`): the dispatch variant — for a tool of a server
   * mounted only with the capability it declares ({@link dispatchInProject}).
   */
  dispatch<T>(project: string | undefined, call: (target: DispatchTarget) => Promise<T>): Promise<T>;
  /** 2.1.193 (M31 `bblc0pf2`): the release for a turn dispatched with `project` ({@link withContextForDelegatedTurn}). */
  forDelegatedTurn<T>(project: string, call: (context: ProjectContext, signal: AbortSignal) => Promise<T>): Promise<T>;
  /**
   * 2.2.8 (M46 `tr4ndisp` step 1): the access evaluation of `subject:dispatch`
   * toward another project, before the release ({@link admitProjectDispatch});
   * throws `ACCESS_DENIED`.
   */
  admitDispatch(project: string, subject: 'threads' | 'consultations', turn?: DispatchTurnLevels): void;
  /**
   * 2.2.8 (M11 `c9fiknse`, brief §5.5): the access evaluation of
   * `consultations:dispatch` toward a peer, before anything reaches it
   * ({@link admitProjectConsultation}); throws `ACCESS_DENIED`.
   */
  admitConsultation(project: string, turn?: DispatchTurnLevels, options?: { readonly outsideWorkspace?: boolean }): void;
  /**
   * 2.2.8 (M55 `7bo43wak`, brief §10.1): the call check of an operation's
   * target parameters ({@link admitProjectOperationCall}); throws `ACCESS_DENIED`.
   */
  admitOperationCall(operation: string, args: Readonly<Record<string, unknown>>, turn?: DispatchTurnLevels): void;
}

export function createCrossProjectReader(deps: ProjectAddressingDeps): CrossProjectReader {
  return {
    currentProjectId: deps.currentProjectId,
    enabled: readsOthersAtAll(deps),
    read: (project, subject, call) => readInProject(deps, project, subject, call),
    dispatch: (project, call) => dispatchInProject(deps, project, call),
    forDelegatedTurn: (project, call) => withContextForDelegatedTurn(deps, project, call),
    admitDispatch: (project, subject, turn) => admitProjectDispatch(deps, project, subject, turn),
    admitConsultation: (project, turn, options) => admitProjectConsultation(deps, project, turn, options),
    admitOperationCall: (operation, args, turn) => admitProjectOperationCall(deps, operation, args, turn),
  };
}
