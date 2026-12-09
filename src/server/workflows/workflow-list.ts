/**
 * 2.1.129 — M66 (Workflow Runs) — the workflow registry (M66 `j50xaclv`) and
 * the owning core of `list_workflows` (spec-operation `list-workflows`,
 * endpoint `get-api-workflows`, dto `workflow-list-row`).
 *
 * The registry is the projects of the workspace with the `workflow`
 * capability (M70), each a candidate in every project of the workspace; a
 * workflow is addressed by its Workflow project's id. There is no cache: every
 * call reads the description from the tree of the marker of the Workflow
 * project's LATEST release (`releaseService.readReleaseFile`, M17
 * `al781pxg`), in that project's context, so a new release is seen by the
 * next call without a restart.
 *
 * Availability for the run project — the conditions in this order, the first
 * one unmet is the reason (the same at the list and at the start):
 *  1. no release → `WORKFLOW_NOT_RELEASED`;
 *  2. the latest release's marker is not in the history →
 *     `RELEASE_CONTENT_UNAVAILABLE`;
 *  3. no description file in the marker's tree, a cut read, or a description
 *     failing the schema or a static rule → `WORKFLOW_DESCRIPTION_INVALID`;
 *  4. a node's `contextType` not a row of the run project's context-type
 *     registry, or an `args` / `planMode` key not matching that row →
 *     `WORKFLOW_UNAVAILABLE` with the node and the missing value.
 *
 * A workflow matches a kind when the `artifact` input of its description has
 * that `kind`. A project whose input kind cannot be read from a release
 * (conditions 1–3) stands on the list of every kind, unavailable. A project
 * whose description read fails with any other error is left out of the call,
 * with a warning.
 */
import { DomainError } from '../services/tags.js';
import type { ReleaseFileResult } from '../services/release.js';
import { ARTIFACT_KIND_OF_ROOT_KIND } from '../services/artifact-registry.js';
import { projectContextTypeRows } from '../services/context-types/registry.js';
import type { ContextTypeRow } from '../services/context-types/row.js';
import { describedNodes, inputKindOf, type WorkflowDescription } from './description.js';
import { validateWorkflowDescription } from './description-validation.js';

export const WORKFLOW_NOT_RELEASED = 'WORKFLOW_NOT_RELEASED' as const;
export const WORKFLOW_RELEASE_CONTENT_UNAVAILABLE = 'RELEASE_CONTENT_UNAVAILABLE' as const;
export const WORKFLOW_DESCRIPTION_INVALID = 'WORKFLOW_DESCRIPTION_INVALID' as const;
export const WORKFLOW_UNAVAILABLE = 'WORKFLOW_UNAVAILABLE' as const;

export { LIST_WORKFLOWS_ERROR_CODES, LIST_WORKFLOWS_SUMMARY } from './list-schema.js';

/** The reason of an unavailable workflow; `node` and `value` only with `WORKFLOW_UNAVAILABLE`. */
export interface WorkflowUnavailableReason {
  code: string;
  node?: string;
  value?: string;
}

/** One `settings` declaration as the start window builds its form from it. */
export interface WorkflowSettingRow {
  key: string;
  type: 'boolean' | 'integer' | 'string';
  default: unknown;
  description?: string;
  minimum?: number;
  maximum?: number;
  enum?: string[];
}

/** DTO `workflow-list-row`. */
export interface WorkflowListRow {
  workflowProject: string;
  name: string;
  description: string | null;
  inputKind: string;
  release: string | null;
  available: boolean;
  reason: WorkflowUnavailableReason | null;
  settings: WorkflowSettingRow[];
}

/** One Workflow project of the workspace, as the registry reads it per call. */
export interface WorkflowCandidate {
  /** The Workflow project's id — the workflow's address. */
  workflowProject: string;
  /** The project's name to display. */
  name: string;
  /** The name of the project's latest release; `null` without a release. */
  release: string | null;
  /**
   * The description file in the tree of the latest release's marker. Throws
   * `RELEASE_CONTENT_UNAVAILABLE` when the marker is not in the history. Not
   * called without a release.
   */
  readDescription(): Promise<ReleaseFileResult>;
}

export interface WorkflowRegistryDeps {
  /** The Workflow projects of the workspace, read per call. */
  candidates(): Promise<readonly WorkflowCandidate[]>;
  /** The capability set of the run project — the source of its context-type registry. */
  capabilities: { has(name: string): boolean };
  /** Where a Workflow project left out of this call is reported; `console.warn` by default. */
  warn?: (message: string) => void;
}

/** A key of the artifact-kind registry (M36): `plans`, `briefs`, `patches`. */
export function isArtifactKindKey(kind: unknown): kind is string {
  return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(ARTIFACT_KIND_OF_ROOT_KIND, kind);
}

/** The outcome of reading one candidate's released description. */
export type ReleasedWorkflowDescription =
  | { ok: true; description: WorkflowDescription }
  | { ok: false; reason: WorkflowUnavailableReason };

/** Conditions 1–3 of the registry over one candidate. */
export async function readReleasedWorkflowDescription(candidate: WorkflowCandidate): Promise<ReleasedWorkflowDescription> {
  if (candidate.release === null) return { ok: false, reason: { code: WORKFLOW_NOT_RELEASED } };
  let file: ReleaseFileResult;
  try {
    file = await candidate.readDescription();
  } catch (err) {
    if (err instanceof DomainError && err.code === WORKFLOW_RELEASE_CONTENT_UNAVAILABLE) {
      return { ok: false, reason: { code: WORKFLOW_RELEASE_CONTENT_UNAVAILABLE } };
    }
    throw err;
  }
  const invalid = { ok: false as const, reason: { code: WORKFLOW_DESCRIPTION_INVALID } };
  if (file.kind !== 'ok' || file.truncated) return invalid;
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.content);
  } catch {
    return invalid;
  }
  if (validateWorkflowDescription(parsed).length > 0) return invalid;
  return { ok: true, description: parsed as WorkflowDescription };
}

/** The key of the `args` of a node that carries the thread column of a row (`plan_path` → `planPath`). */
function argsKeyOf(row: ContextTypeRow): string | null {
  return row.threadArtifact === null ? null : row.threadArtifact.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
}

/**
 * Condition 4 of the registry: every `context-agent` names a row of the run
 * project's context-type registry, its `args` keys are the row's thread
 * column, and its `planMode` agrees with the row's posture. `null` when the
 * description passes; otherwise the first node with the missing value.
 */
export function workflowProjectAvailability(
  desc: WorkflowDescription,
  capabilities: { has(name: string): boolean },
): WorkflowUnavailableReason | null {
  const rows = new Map(projectContextTypeRows(capabilities).map((r) => [r.value as string, r]));
  for (const { id, node } of describedNodes(desc)) {
    if (node.type !== 'context-agent') continue;
    const row = rows.get(node.contextType);
    if (!row) return { code: WORKFLOW_UNAVAILABLE, node: id, value: node.contextType };
    const allowed = argsKeyOf(row);
    for (const key of Object.keys(node.args ?? {})) {
      if (key !== allowed) return { code: WORKFLOW_UNAVAILABLE, node: id, value: key };
    }
    if (node.planMode !== undefined) {
      const posture = row.posture;
      const mismatch =
        (posture.kind === 'unavailable' && node.planMode) || (posture.kind === 'pinned' && posture.planMode !== node.planMode);
      if (mismatch) return { code: WORKFLOW_UNAVAILABLE, node: id, value: 'planMode' };
    }
  }
  return null;
}

/** The `settings` declarations of a description as rows of the start window's form. */
export function workflowSettingRows(desc: WorkflowDescription): WorkflowSettingRow[] {
  return Object.entries(desc.settings ?? {}).map(([key, decl]) => {
    const row: WorkflowSettingRow = { key, type: decl.type, default: decl.default };
    if (decl.description !== undefined) row.description = decl.description;
    if (decl.type === 'integer') {
      if (decl.minimum !== undefined) row.minimum = decl.minimum;
      if (decl.maximum !== undefined) row.maximum = decl.maximum;
    }
    if (decl.type === 'string' && decl.enum) row.enum = [...decl.enum];
    return row;
  });
}

/**
 * The artifact kinds that are the input of a workflow available in the run
 * project: the `artifact` input kind of every released description that
 * passes conditions 1–4. A candidate whose read fails is left out, with a
 * warning, as on the list.
 */
export async function workflowInputKinds(deps: WorkflowRegistryDeps): Promise<Set<string>> {
  const kinds = new Set<string>();
  for (const candidate of await deps.candidates()) {
    let read: ReleasedWorkflowDescription;
    try {
      read = await readReleasedWorkflowDescription(candidate);
    } catch (err) {
      (deps.warn ?? console.warn)(
        `[workflows] Workflow project '${candidate.workflowProject}' left out of the input kinds: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }
    if (!read.ok || workflowProjectAvailability(read.description, deps.capabilities) !== null) continue;
    const kind = inputKindOf(read.description);
    if (typeof kind === 'string') kinds.add(kind);
  }
  return kinds;
}

/**
 * `list_workflows`: every Workflow project of the workspace whose released
 * description has an `artifact` input of `kind`, plus every project whose
 * input kind cannot be read from a release, each with its availability in the
 * run project. Sorted by the project's name; an empty list is no refusal.
 * `kind` missing or not a key of the artifact-kind registry → `INVALID_ARGS`.
 */
export async function listWorkflows(deps: WorkflowRegistryDeps, kind: unknown): Promise<{ workflows: WorkflowListRow[] }> {
  if (!isArtifactKindKey(kind)) {
    throw new DomainError(
      'INVALID_ARGS',
      kind === undefined || kind === '' ? 'the kind of artifact is required' : `${JSON.stringify(kind)} is not a key of the artifact-kind registry`,
      `pass kind as one of ${Object.keys(ARTIFACT_KIND_OF_ROOT_KIND).join(', ')}`,
    );
  }
  const rows: WorkflowListRow[] = [];
  for (const candidate of await deps.candidates()) {
    const base = { workflowProject: candidate.workflowProject, name: candidate.name, release: candidate.release };
    let read: ReleasedWorkflowDescription;
    try {
      read = await readReleasedWorkflowDescription(candidate);
    } catch (err) {
      // An unexpected read error of one Workflow project (e.g. git) leaves that
      // project out of this call, like a project whose context cannot be had.
      (deps.warn ?? console.warn)(
        `[workflows] Workflow project '${candidate.workflowProject}' left out of the list: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }
    if (!read.ok) {
      rows.push({ ...base, description: null, inputKind: kind, available: false, reason: read.reason, settings: [] });
      continue;
    }
    const desc = read.description;
    if (inputKindOf(desc) !== kind) continue;
    const reason = workflowProjectAvailability(desc, deps.capabilities);
    rows.push({
      ...base,
      description: desc.description ?? null,
      inputKind: kind,
      available: reason === null,
      reason,
      settings: workflowSettingRows(desc),
    });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name) || a.workflowProject.localeCompare(b.workflowProject));
  return { workflows: rows };
}
