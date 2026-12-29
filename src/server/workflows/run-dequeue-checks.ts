/**
 * 2.2.43 — M66 (Workflow Runs) — the checks of a dequeue that read the
 * workspace NOW, ready to be handed to the dequeue of the head's project
 * context (M66 `4x1gaif3`, `35o2s4hr`):
 *
 *  - step 3, the second cell — {@link workflowRunDispatcherAdmission}: for an
 *    entry with a dispatch index row, the dispatcher project's
 *    `workflow-runs:dispatch` toward the run's project, when it is another
 *    project, evaluated anew (levels 1–3: no turn at a dequeue, so no row and
 *    no modifiers) on the dispatcher's relation as committed now. The
 *    refusal is `ACCESS_DENIED` (`WorkflowRunDequeueDeps.admitDispatcher`).
 *  - step 7 — {@link workflowInputExists}: the input artifact of a new start is
 *    a file in the root of its artifact kind in the artifact's project; else
 *    `404 WORKFLOW_INPUT_NOT_FOUND` (`WorkflowStartDeps.inputExists`).
 *
 * The source of the dispatcher's access is built from the workspace's project
 * records and the registry of project types alone
 * ({@link workspaceAccessSourceOf}): no context of the dispatcher is built and
 * nothing is activated; its relation is the sanctioned peer read of its
 * `config.json` (`workspace/peer-config.ts`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { WORKFLOW_RUNS_SUBJECT } from '../../shared/subjects.js';
import type { WorkflowRunInput } from '../../shared/workflow-runs.js';
import { evaluateAccess, passTargetLevel, type AccessSource, type TargetLevelCheck } from '../access/evaluate.js';
import { rootDirAbs, type RootKind, type RootRegistry } from '../roots/registry.js';
import { ARTIFACT_ROOT_KIND, type ArtifactKind, type ArtifactRootKind } from '../services/chat-artifacts.js';
import { readPeerAccess } from '../workspace/peer-config.js';
import type { ProjectTypeReading } from '../project-types/registry.js';
import type { WorkflowRunQueueEntry } from './run-queue.js';

// ── step 7: the input artifact ────────────────────────────────────────────────

/** What the input check reads of the artifact's project: its directory and its roots. */
export interface WorkflowInputProject {
  projectDir: string;
  roots: Pick<RootRegistry, 'byKind'>;
}

const ARTIFACT_ROOT_KINDS: ReadonlySet<string> = new Set<ArtifactRootKind>(Object.values(ARTIFACT_ROOT_KIND));

/**
 * The root kind of an input's kind: the artifact-kind key (`plans`, `briefs`,
 * `patches`) as it is, the singular of an older caller (`plan`, …) mapped;
 * `null` for a kind that names no artifact root (a description without an
 * `artifact` input gives `''`).
 */
export function artifactRootKindOf(kind: string): ArtifactRootKind | null {
  if (ARTIFACT_ROOT_KINDS.has(kind)) return kind as ArtifactRootKind;
  if (Object.hasOwn(ARTIFACT_ROOT_KIND, kind)) return ARTIFACT_ROOT_KIND[kind as ArtifactKind];
  return null;
}

function realpathOrNull(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

/** Is `rel` a file inside `rootDir` — a relative path, not escaping the root, also through a symlink? */
function fileInRoot(rootDir: string, rel: string): boolean {
  if (rel === '' || path.isAbsolute(rel)) return false;
  const abs = path.resolve(rootDir, rel);
  const realRoot = realpathOrNull(rootDir);
  const realFile = realpathOrNull(abs);
  if (realRoot === null || realFile === null) return false;
  const inside = path.relative(realRoot, realFile);
  if (inside === '' || inside.startsWith('..') || path.isAbsolute(inside)) return false;
  try {
    return fs.statSync(realFile).isFile();
  } catch {
    return false;
  }
}

/**
 * 2.2.43 (M66 `4x1gaif3` step 7, `35o2s4hr`): the predicate "the input artifact
 * exists in the artifact's project", read NOW — the file `input.path` in a root
 * of the input's artifact kind of project `input.projectId`
 * (`projectOf(input.projectId)`; `null` — the project is not in the workspace,
 * so the artifact is not there). A kind that names no artifact root checks
 * nothing: there is no artifact to look up. Hand it as
 * `WorkflowStartDeps.inputExists` (`loopDeps` of the head's context).
 */
export function workflowInputExists(projectOf: (projectId: string) => WorkflowInputProject | null): (input: WorkflowRunInput) => boolean {
  return (input) => {
    const rootKind = artifactRootKindOf(input.kind);
    if (rootKind === null) return true;
    const project = projectOf(input.projectId);
    if (!project) return false;
    return project.roots.byKind(rootKind as RootKind).some((root) => fileInRoot(rootDirAbs(project.projectDir, root), input.path));
  };
}

// ── step 3: the dispatcher's `workflow-runs:dispatch` ──────────────────────────

export interface WorkflowRunDispatcherAdmissionDeps {
  /** The dispatch index row of a run (`WorkflowRunDispatchIndex.get`); `null` — no row. */
  dispatchRowOf: (runProjectId: string, runId: string) => { dispatcherProjectId: string } | null;
  /**
   * The dispatcher project as the access evaluation sees it, read now
   * ({@link workspaceAccessSourceOf}); `null` — it is no project of the
   * workspace any more: there is no relation to evaluate, nothing is checked.
   */
  sourceOf: (projectId: string) => AccessSource | null;
  /** Level 3 (the run's project); default — every target passes. */
  targetCheck?: TargetLevelCheck;
}

/**
 * 2.2.43 (M66 `4x1gaif3` step 3): the dispatcher's access anew at a dequeue —
 * for an entry with a dispatch index row whose dispatcher project is not the
 * run's project, one evaluation in `call` mode of `workflow-runs:dispatch` of
 * the dispatcher project toward the run's project (levels 1–3). Throws the
 * refusal (`ACCESS_DENIED`); an entry without a row, or dispatched from the
 * run's own project, is not checked. Hand it as
 * `WorkflowRunDequeueDeps.admitDispatcher`.
 */
export function workflowRunDispatcherAdmission(deps: WorkflowRunDispatcherAdmissionDeps): (entry: WorkflowRunQueueEntry) => void {
  return (entry) => {
    const row = deps.dispatchRowOf(entry.runProjectId, entry.runId);
    if (!row || row.dispatcherProjectId === entry.runProjectId) return;
    const source = deps.sourceOf(row.dispatcherProjectId);
    if (!source) return;
    const decision = evaluateAccess({
      source,
      toward: { kind: 'others', projectId: entry.runProjectId },
      subject: WORKFLOW_RUNS_SUBJECT,
      action: 'dispatch',
      row: null,
      modifiers: null,
      mode: 'call',
      targetCheck: deps.targetCheck ?? passTargetLevel,
    });
    if (!decision.pass) throw decision.refusal;
  };
}

export interface WorkspaceAccessSourceDeps {
  /** The workspace's project records, read per call. */
  workspaceProjects: () => readonly { id: string; cwd: string; projectType?: string }[];
  /** The reading of the type a record's copy names (`ProjectTypeRegistry.typeOfCopy`); `null` — unknown type. */
  typeOfCopy: (copy: string | undefined) => Pick<ProjectTypeReading, 'capabilities' | 'others'> | null;
  /** The project's relation as committed; default — the sanctioned peer read of its `config.json`. */
  readAccess?: (cwd: string) => AccessSource['access'];
}

/**
 * A project of the workspace as the access evaluation sees it, read now from
 * its record, the registry of project types and its committed relation —
 * without building its context. `null` for a project that is no longer in the
 * workspace or whose type this version does not know.
 */
export function workspaceAccessSourceOf(deps: WorkspaceAccessSourceDeps): (projectId: string) => AccessSource | null {
  return (projectId) => {
    const record = deps.workspaceProjects().find((p) => p.id === projectId);
    if (!record) return null;
    const type = deps.typeOfCopy(record.projectType);
    if (!type) return null;
    const access = (deps.readAccess ?? readPeerAccess)(record.cwd);
    return { id: projectId, capabilities: type.capabilities, others: type.others, ...(access ? { access } : {}) };
  };
}
