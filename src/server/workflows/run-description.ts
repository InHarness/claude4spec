/**
 * 2.1.129 — M66 (Workflow Runs) — the description a run executes (M66
 * `1rjdg8u6`, `1pt9rpzs`, `j50xaclv`, `vhzwphy5`).
 *
 *  - A new start reads the description of a Workflow project: from the tree of
 *    the marker of its LATEST release, from an explicit marker SHA (a Remote
 *    Run's start), or — a draft run, local only — from its working tree. The
 *    availability conditions are the registry's, in its order and with its
 *    reasons: `WORKFLOW_NOT_RELEASED`, `RELEASE_CONTENT_UNAVAILABLE`,
 *    `WORKFLOW_DESCRIPTION_INVALID`, `WORKFLOW_UNAVAILABLE` (a draft run skips
 *    the first two). An id outside the registry is `WORKFLOW_NOT_FOUND`.
 *  - A resume reads the description by the `releaseSha` of the run file, in
 *    the context of `workflowProject`, or a draft run's copy `description`;
 *    never from the registry or the working tree.
 *  - The settings values: a key outside the description's `settings`, or a
 *    value against its declaration's type or bounds, is
 *    `WORKFLOW_SETTING_INVALID`; a key not given takes its `default`. Values
 *    from the terminal come as strings and are read by the declaration's type.
 *  - The engine's loop is still driven by the code declarations of the
 *    workflow registry: the declaration that executes a description is the one
 *    whose input kind and commit repository are the description's
 *    ({@link executingDeclaration}).
 *
 * Pure except for the source's read.
 */
import { ARTIFACT_KIND_OF_ROOT_KIND } from '../services/artifact-registry.js';
import type { ReleaseFileResult } from '../services/release.js';
import { DomainError } from '../services/tags.js';
import type { WorkflowDeclaration } from './declaration.js';
import { inputKindOf, type WorkflowDescription, type WorkflowSettingDeclaration } from './description.js';
import { validateWorkflowDescription } from './description-validation.js';
import { findWorkflow } from './registry.js';
import type { WorkflowDescriptionRead, WorkflowDescriptionSource, WorkflowDescriptionVersion } from './workflow-candidates.js';
import { workflowProjectAvailability } from './workflow-list.js';

/** A refusal of the description's resolution: the engine's code, a message, and the node and value of `WORKFLOW_UNAVAILABLE`. */
export interface RunDescriptionRefusal {
  code:
    | 'WORKFLOW_NOT_FOUND'
    | 'WORKFLOW_NOT_RELEASED'
    | 'RELEASE_CONTENT_UNAVAILABLE'
    | 'WORKFLOW_DESCRIPTION_INVALID'
    | 'WORKFLOW_UNAVAILABLE'
    | 'WORKFLOW_SETTING_INVALID';
  message: string;
  node?: string;
  value?: string;
}

/** The description a run executes, with where it was read from. */
export interface ResolvedRunDescription {
  description: WorkflowDescription;
  /** The release and its marker SHA; both `null` for a draft run. */
  release: string | null;
  releaseSha: string | null;
}

export type RunDescriptionOutcome = { ok: true; value: ResolvedRunDescription } | { ok: false; refusal: RunDescriptionRefusal };

const refusal = (code: RunDescriptionRefusal['code'], message: string, extra: Pick<RunDescriptionRefusal, 'node' | 'value'> = {}) =>
  ({ ok: false, refusal: { code, message, ...extra } }) as const;

/** The parsed description of a read file; `null` when it fails the schema or a static rule (or is cut, binary or absent). */
export function parsedDescription(file: ReleaseFileResult): WorkflowDescription | null {
  if (file.kind !== 'ok' || file.truncated) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.content);
  } catch {
    return null;
  }
  return validateWorkflowDescription(parsed).length === 0 ? (parsed as WorkflowDescription) : null;
}

/** Condition 4 of the registry against the run project, as a refusal. */
function availability(
  workflowProject: string,
  desc: WorkflowDescription,
  capabilities: { has(name: string): boolean },
): RunDescriptionRefusal | null {
  const reason = workflowProjectAvailability(desc, capabilities);
  if (!reason) return null;
  return {
    code: 'WORKFLOW_UNAVAILABLE',
    message: `Workflow ${JSON.stringify(workflowProject)} is not available in this project: node ${reason.node ?? '?'} needs ${JSON.stringify(reason.value ?? '?')}.`,
    ...(reason.node !== undefined ? { node: reason.node } : {}),
    ...(reason.value !== undefined ? { value: reason.value } : {}),
  };
}

/**
 * The description of a NEW run of `workflowProject` at `version`, checked by
 * the registry's availability conditions for the run project.
 */
export async function resolveNewRunDescription(
  source: WorkflowDescriptionSource,
  workflowProject: string,
  version: WorkflowDescriptionVersion,
  capabilities: { has(name: string): boolean },
): Promise<RunDescriptionOutcome> {
  let read: WorkflowDescriptionRead;
  try {
    read = await source.read(workflowProject, version);
  } catch (err) {
    if (err instanceof DomainError && err.code === 'RELEASE_CONTENT_UNAVAILABLE') {
      return refusal('RELEASE_CONTENT_UNAVAILABLE', `The description of workflow ${JSON.stringify(workflowProject)} cannot be read: ${err.message}`);
    }
    throw err;
  }
  if (read.kind === 'not-found') {
    return refusal('WORKFLOW_NOT_FOUND', `Workflow ${JSON.stringify(workflowProject)} is not in the workflow registry: no Workflow project of the workspace has that id.`);
  }
  if (read.kind === 'not-released') {
    return refusal('WORKFLOW_NOT_RELEASED', `Workflow project ${JSON.stringify(workflowProject)} has no release.`);
  }
  const description = parsedDescription(read.file);
  if (!description) {
    return refusal(
      'WORKFLOW_DESCRIPTION_INVALID',
      `The description of workflow ${JSON.stringify(workflowProject)}${read.release ? ` in release ${read.release}` : ''} is missing or invalid.`,
    );
  }
  const unavailable = availability(workflowProject, description, capabilities);
  if (unavailable) return { ok: false, refusal: unavailable };
  return { ok: true, value: { description, release: read.release, releaseSha: read.releaseSha } };
}

/**
 * The description of a RESUMED run: by its `releaseSha` in the context of its
 * `workflowProject`, or its draft copy. Never the registry's latest release.
 */
export async function resolveResumedRunDescription(
  source: WorkflowDescriptionSource | undefined,
  file: { workflowProject: string; release?: string; releaseSha?: string; draft?: true; description?: Record<string, unknown> },
): Promise<RunDescriptionOutcome> {
  if (file.draft) {
    const description = parsedDescription({ kind: 'ok', content: JSON.stringify(file.description ?? {}), truncated: false });
    if (!description) return refusal('WORKFLOW_DESCRIPTION_INVALID', `The draft description copied in the run file of ${JSON.stringify(file.workflowProject)} is invalid.`);
    return { ok: true, value: { description, release: null, releaseSha: null } };
  }
  if (!source || !file.releaseSha) {
    return refusal('RELEASE_CONTENT_UNAVAILABLE', `The run file names no release marker of workflow ${JSON.stringify(file.workflowProject)} to read the description from.`);
  }
  let read: WorkflowDescriptionRead;
  try {
    read = await source.read(file.workflowProject, { kind: 'sha', sha: file.releaseSha });
  } catch (err) {
    if (err instanceof DomainError && err.code === 'RELEASE_CONTENT_UNAVAILABLE') {
      return refusal(
        'RELEASE_CONTENT_UNAVAILABLE',
        `The marker ${file.releaseSha} of release ${file.release ?? '?'} of workflow ${JSON.stringify(file.workflowProject)} is not in the history any more.`,
      );
    }
    throw err;
  }
  if (read.kind === 'not-found') {
    return refusal('WORKFLOW_NOT_FOUND', `Workflow ${JSON.stringify(file.workflowProject)} of the run is not a Workflow project of this workspace.`);
  }
  if (read.kind === 'not-released') {
    return refusal('RELEASE_CONTENT_UNAVAILABLE', `Workflow project ${JSON.stringify(file.workflowProject)} has no release with the marker ${file.releaseSha}.`);
  }
  const description = parsedDescription(read.file);
  if (!description) {
    return refusal('WORKFLOW_DESCRIPTION_INVALID', `The description of workflow ${JSON.stringify(file.workflowProject)} at ${file.releaseSha} is missing or invalid.`);
  }
  return { ok: true, value: { description, release: read.release, releaseSha: read.releaseSha } };
}

/** One value read by its declaration; `undefined` when it does not match. Strings from the terminal are read by the type. */
function settingValue(decl: WorkflowSettingDeclaration, raw: unknown): unknown {
  switch (decl.type) {
    case 'boolean':
      if (typeof raw === 'boolean') return raw;
      if (raw === 'true') return true;
      if (raw === 'false') return false;
      return undefined;
    case 'integer': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
      if (!Number.isSafeInteger(n)) return undefined;
      if (decl.minimum !== undefined && n < decl.minimum) return undefined;
      if (decl.maximum !== undefined && n > decl.maximum) return undefined;
      return n;
    }
    case 'string':
      if (typeof raw !== 'string') return undefined;
      if (decl.enum && !decl.enum.includes(raw)) return undefined;
      return raw;
  }
}

/** What a declaration accepts, for the refusal's message. */
function settingShape(decl: WorkflowSettingDeclaration): string {
  if (decl.type === 'integer') {
    const bounds = [decl.minimum !== undefined ? `≥ ${decl.minimum}` : null, decl.maximum !== undefined ? `≤ ${decl.maximum}` : null].filter(Boolean);
    return `an integer${bounds.length ? ` ${bounds.join(' and ')}` : ''}`;
  }
  if (decl.type === 'string') return decl.enum ? `one of ${decl.enum.join(', ')}` : 'a string';
  return 'true or false';
}

/**
 * The value of every key of the description's `settings` — the one given at
 * start, read by its declaration, or the declaration's `default`. A key
 * outside the declarations, or a value against its declaration, refuses
 * `WORKFLOW_SETTING_INVALID`.
 */
export function workflowRunSettingValues(
  desc: Pick<WorkflowDescription, 'settings'>,
  given: Readonly<Record<string, unknown>> | undefined,
): { ok: true; values: Record<string, unknown> } | { ok: false; refusal: RunDescriptionRefusal } {
  const decls = desc.settings ?? {};
  for (const key of Object.keys(given ?? {})) {
    if (!Object.prototype.hasOwnProperty.call(decls, key)) {
      const known = Object.keys(decls);
      return refusal(
        'WORKFLOW_SETTING_INVALID',
        `The settings key ${JSON.stringify(key)} is not declared by the workflow's description${known.length ? ` (declared: ${known.join(', ')})` : ' (it declares none)'}.`,
      );
    }
  }
  const values: Record<string, unknown> = {};
  for (const [key, decl] of Object.entries(decls)) {
    if (given && Object.prototype.hasOwnProperty.call(given, key)) {
      const value = settingValue(decl, given[key]);
      if (value === undefined) {
        return refusal('WORKFLOW_SETTING_INVALID', `The value ${JSON.stringify(given[key])} of setting ${JSON.stringify(key)} is not ${settingShape(decl)}.`);
      }
      values[key] = value;
    } else {
      values[key] = decl.default;
    }
  }
  return { ok: true, values };
}

/**
 * The engine declaration that executes `desc` in the run project: the one of
 * the registry the project has whose input kind is the artifact kind of the
 * description's `artifact` input and whose commit repository is the
 * description's. `null` when none — the workflow is then not available here.
 */
export function executingDeclaration(
  desc: Pick<WorkflowDescription, 'inputs' | 'commitRepository'>,
  capabilities: { has(name: string): boolean },
  registry: ReadonlyMap<string, WorkflowDeclaration>,
): WorkflowDeclaration | null {
  const kind = inputKindOf(desc);
  const artifactKind = kind ? (ARTIFACT_KIND_OF_ROOT_KIND as Readonly<Record<string, string>>)[kind] : undefined;
  for (const decl of registry.values()) {
    if (decl.workflow.commitRepository !== desc.commitRepository) continue;
    if (decl.workflow.input.kind !== artifactKind && decl.workflow.input.kind !== kind) continue;
    if (findWorkflow(decl.workflow.name, capabilities, registry)) return decl;
  }
  return null;
}
