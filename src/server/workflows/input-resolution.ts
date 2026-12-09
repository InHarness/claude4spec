/**
 * 2.1.129 — M66 (Workflow Runs) — the input resolution (M66 `zayvd1h0`): the
 * engine's third operation, next to the start and the stop. It is internal: it
 * runs in the server's process without any channel, so it has no record in the
 * operation catalog (M66 `vk0kul02`). The Remote Run module calls it when it
 * orders a run on a runner host, before the order enters the registry
 * (M55 `co15xdon`).
 *
 * It takes the id of a Workflow project, the artifact and, optionally, the
 * artifact's project, reads the description of the Workflow project's LATEST
 * release (judged by the registry's availability conditions against the run
 * project, M66 `j50xaclv`) and returns, by the description's one `inputs`
 * entry:
 *  - kind — the input's artifact-kind key (`plans`, `briefs`, `patches`);
 *  - project — with `project: 'run'` (or none) the project the run is ordered
 *    in (a different project given is a mismatch); with `project: 'param'`
 *    the project the order names, which it must name;
 *  - file — a relative markdown file in that kind's root
 *    ({@link relativeArtifactPath});
 * and the release's name and marker SHA the description was read from.
 *
 * Refusals:
 *  - `WORKFLOW_INPUT_INVALID` — an id outside the workflow registry, or an
 *    artifact that does not match the description's `inputs`. It is a refusal
 *    of the resolution, not of a start (M66 `1rjdg8u6`);
 *  - `WORKFLOW_NOT_RELEASED`, `RELEASE_CONTENT_UNAVAILABLE`,
 *    `WORKFLOW_DESCRIPTION_INVALID`, `WORKFLOW_UNAVAILABLE` — the registry's
 *    availability conditions, with the local start's reason (and, for the
 *    last, its node and value).
 *
 * The engine knows no workflow's content: every rule comes from the
 * description (M66 `3azq033q`).
 */
import type { WorkflowDescription } from './description.js';
import { relativeArtifactPath } from './declaration.js';
import { resolveNewRunDescription, type RunDescriptionRefusal } from './run-description.js';
import type { WorkflowDescriptionSource } from './workflow-candidates.js';

/** The code of the resolution's own refusal. */
export const WORKFLOW_INPUT_INVALID = 'WORKFLOW_INPUT_INVALID' as const;

/** `inputs.<name>.project` of a description whose artifact lies in the project the run is ordered in. */
export const RUN_INPUT_PROJECT = 'run';
/** `inputs.<name>.project` of a description whose artifact's project the order names. */
export const PARAM_INPUT_PROJECT = 'param';

/** The codes of the resolution's refusals. */
export type WorkflowInputRefusalCode =
  | typeof WORKFLOW_INPUT_INVALID
  | 'WORKFLOW_NOT_RELEASED'
  | 'RELEASE_CONTENT_UNAVAILABLE'
  | 'WORKFLOW_DESCRIPTION_INVALID'
  | 'WORKFLOW_UNAVAILABLE';

/** A refusal of an input resolution: its code, a message and, for `WORKFLOW_UNAVAILABLE`, the node and value. */
export class WorkflowInputRefusalError extends Error {
  constructor(
    readonly code: WorkflowInputRefusalCode,
    message: string,
    readonly node?: string,
    readonly value?: string,
  ) {
    super(message);
    this.name = 'WorkflowInputRefusalError';
  }
}

/** The resolution's own refusal: `WORKFLOW_INPUT_INVALID`. */
export class WorkflowInputInvalidError extends WorkflowInputRefusalError {
  constructor(message: string) {
    super(WORKFLOW_INPUT_INVALID, message);
    this.name = 'WorkflowInputInvalidError';
  }
}

/** What the resolution is asked: the Workflow project, the artifact and, optionally, the artifact's project. */
export interface WorkflowInputResolutionRequest {
  /** The id of the Workflow project. */
  workflow: string;
  artifact: string;
  artifactProjectId?: string | null;
}

/** Where the resolution runs: the project the run is ordered in, its capabilities and the reader of descriptions. */
export interface WorkflowInputResolutionContext {
  projectId: string;
  /** The run project's capabilities, for the availability condition; omitted — every capability. */
  capabilities?: { has(name: string): boolean };
  /** The reader of Workflow projects' descriptions; without one no Workflow project can be read. */
  source?: WorkflowDescriptionSource;
}

/** The resolved input: the artifact, and the release whose description gave its rule. */
export interface ResolvedWorkflowInput {
  /** The artifact-kind key of the description's input (`plans`, `briefs`, `patches`). */
  kind: string;
  /** The artifact's project. */
  projectId: string;
  /** The artifact's file, relative to the root of its kind. */
  path: string;
  /** The latest release of the Workflow project and its marker SHA. */
  release: string | null;
  releaseSha: string;
  /** The description read from that marker. */
  description: WorkflowDescription;
}

const EVERY_CAPABILITY = { has: () => true };

function invalid(message: string): never {
  throw new WorkflowInputInvalidError(message);
}

function refused(r: RunDescriptionRefusal): never {
  switch (r.code) {
    case 'WORKFLOW_NOT_RELEASED':
    case 'RELEASE_CONTENT_UNAVAILABLE':
    case 'WORKFLOW_DESCRIPTION_INVALID':
    case 'WORKFLOW_UNAVAILABLE':
      throw new WorkflowInputRefusalError(r.code, r.message, r.node, r.value);
    default:
      // `WORKFLOW_NOT_FOUND`: an id that is no Workflow project of the workspace.
      return invalid(r.message);
  }
}

/**
 * The artifact of a description's input, by its one `inputs` entry: `{ kind,
 * projectId, path }`, or throws {@link WorkflowInputInvalidError}. Pure.
 */
export function resolveDescriptionInput(
  workflow: string,
  description: Pick<WorkflowDescription, 'inputs'>,
  runProjectId: string,
  request: Pick<WorkflowInputResolutionRequest, 'artifact' | 'artifactProjectId'>,
): { kind: string; projectId: string; path: string } {
  const entries = Object.entries(description.inputs ?? {});
  if (entries.length !== 1) invalid(`The description of workflow ${JSON.stringify(workflow)} does not declare exactly one input artifact.`);
  const [, declared] = entries[0]!;
  const kind = declared.kind;

  const given = request.artifactProjectId ?? null;
  if (given !== null && (typeof given !== 'string' || given === '')) {
    invalid('The artifact project must be a non-empty string.');
  }

  // inputs.<name>.project → the artifact's project.
  let projectId: string;
  if ((declared.project ?? RUN_INPUT_PROJECT) === RUN_INPUT_PROJECT) {
    if (given !== null && given !== runProjectId) {
      invalid(`Workflow ${workflow} takes its ${kind} from the run project ${runProjectId}, not from project ${given}.`);
    }
    projectId = runProjectId;
  } else {
    if (given === null) {
      invalid(`Workflow ${workflow} takes its ${kind} from a project the order names: name the artifact's project (--input-project).`);
    }
    projectId = given;
  }

  // The file: a relative markdown file in the root of the kind.
  const artifact = request.artifact;
  const path = typeof artifact === 'string' && artifact !== '' ? relativeArtifactPath(artifact) : null;
  if (path === null) {
    invalid(
      `Artifact ${JSON.stringify(artifact)} does not match the input of workflow ${workflow}: expected a relative markdown file in the root of ${kind}.`,
    );
  }
  return { kind, projectId, path };
}

/**
 * Resolves the input of a run of the Workflow project `request.workflow` from
 * the description of its latest release, or throws
 * {@link WorkflowInputRefusalError} ({@link WorkflowInputInvalidError} for
 * `WORKFLOW_INPUT_INVALID`).
 */
export async function resolveWorkflowInput(
  ctx: WorkflowInputResolutionContext,
  request: WorkflowInputResolutionRequest,
): Promise<ResolvedWorkflowInput> {
  const workflow = request.workflow;
  if (typeof workflow !== 'string' || workflow === '') invalid(`Workflow ${JSON.stringify(workflow)} is not in the workflow registry.`);
  if (!ctx.source) {
    invalid(`Workflow ${JSON.stringify(workflow)} is not in the workflow registry: no Workflow project can be read here.`);
  }
  const resolved = await resolveNewRunDescription(ctx.source, workflow, { kind: 'latest' }, ctx.capabilities ?? EVERY_CAPABILITY);
  if (!resolved.ok) refused(resolved.refusal);
  const { description, release, releaseSha } = resolved.value;
  if (!releaseSha) {
    throw new WorkflowInputRefusalError(
      'RELEASE_CONTENT_UNAVAILABLE',
      `The release marker of Workflow project ${JSON.stringify(workflow)} cannot be read.`,
    );
  }
  const input = resolveDescriptionInput(workflow, description, ctx.projectId, request);
  return { ...input, release, releaseSha, description };
}
