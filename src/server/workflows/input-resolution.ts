/**
 * 2.1.116 — M66 (Workflow Runs) — the input resolution (M66 `zayvd1h0`): the
 * engine's third operation, next to the start and the stop. It is internal: it
 * runs in the server's process without any channel, so it has no record in the
 * operation catalog (M66 `vk0kul02`). The Remote Run module calls it when it
 * orders a run on a runner host, before the order enters the registry
 * (M55 `co15xdon`).
 *
 * It takes the workflow's name, the artifact and, optionally, the artifact's
 * project, and returns the artifact's kind, project and file according to the
 * field `Wejście` of that workflow's declaration (L22 `nproes48`):
 *  - kind — the declaration's artifact kind;
 *  - project — with `project: 'current'` the project the run is ordered in (a
 *    different project given is a mismatch); with any other value the project
 *    the order names, which it must name;
 *  - file — the declaration's `file.pathOf(artifact)`, or without `file` the
 *    default rule {@link relativeArtifactPath}.
 *
 * Refusal: `WORKFLOW_INPUT_INVALID` — a name outside the workflow registry, or
 * an artifact that does not match the declaration's `Wejście`. It is a refusal
 * of the resolution, not of a start (M66 `1rjdg8u6`).
 *
 * The engine knows no workflow's content: every rule comes from the
 * declaration (M66 `3azq033q`).
 */
import type { WorkflowRunInput } from '../../shared/workflow-runs.js';
import { relativeArtifactPath, type WorkflowDeclaration } from './declaration.js';
import { findWorkflow, WORKFLOW_REGISTRY } from './registry.js';

/** The code of the resolution's refusal. */
export const WORKFLOW_INPUT_INVALID = 'WORKFLOW_INPUT_INVALID' as const;

/** `Wejście.project` of a declaration whose artifact lies in the project the run is ordered in. */
export const CURRENT_INPUT_PROJECT = 'current';

/** The refusal of an input resolution. */
export class WorkflowInputInvalidError extends Error {
  readonly code = WORKFLOW_INPUT_INVALID;
  constructor(message: string) {
    super(message);
    this.name = 'WorkflowInputInvalidError';
  }
}

/** What the resolution is asked: the workflow, the artifact and, optionally, the artifact's project. */
export interface WorkflowInputResolutionRequest {
  workflow: string;
  artifact: string;
  artifactProjectId?: string | null;
}

/** Where the resolution runs: the project the run is ordered in. */
export interface WorkflowInputResolutionContext {
  projectId: string;
  /**
   * The project's capabilities; when given, a workflow the project does not
   * have (M66 `8icfbtzp`) is outside the registry for it.
   */
  capabilities?: { has(name: string): boolean };
  registry?: ReadonlyMap<string, WorkflowDeclaration>;
}

function invalid(message: string): never {
  throw new WorkflowInputInvalidError(message);
}

/**
 * Resolves the input of a run of `request.workflow`: `{ kind, projectId, path }`,
 * or throws {@link WorkflowInputInvalidError}.
 */
export function resolveWorkflowInput(
  ctx: WorkflowInputResolutionContext,
  request: WorkflowInputResolutionRequest,
): WorkflowRunInput {
  const registry = ctx.registry ?? WORKFLOW_REGISTRY;
  const name = request.workflow;
  const decl =
    typeof name !== 'string' || name === ''
      ? null
      : ctx.capabilities
        ? findWorkflow(name, ctx.capabilities, registry)
        : (registry.get(name) ?? null);
  if (!decl) invalid(`Workflow ${JSON.stringify(name)} is not in the workflow registry.`);

  const declared = decl.workflow.input;
  const given = request.artifactProjectId ?? null;
  if (given !== null && (typeof given !== 'string' || given === '')) {
    invalid('The artifact project must be a non-empty string.');
  }

  // Wejście → projekt artefaktu.
  let projectId: string;
  if (declared.project === CURRENT_INPUT_PROJECT) {
    if (given !== null && given !== ctx.projectId) {
      invalid(
        `Workflow ${name} takes its ${declared.kind} from the current project ${ctx.projectId}, not from project ${given}.`,
      );
    }
    projectId = ctx.projectId;
  } else {
    if (given === null) {
      invalid(`Workflow ${name} takes its ${declared.kind} from another project: name the artifact's project (--input-project).`);
    }
    projectId = given;
  }

  // Wejście → plik artefaktu.
  const artifact = request.artifact;
  const path = typeof artifact === 'string' && artifact !== '' ? (declared.file ? declared.file.pathOf(artifact) : relativeArtifactPath(artifact)) : null;
  if (path === null) {
    const what = declared.file ? declared.file.description : `a relative markdown file of the ${declared.kind}`;
    invalid(`Artifact ${JSON.stringify(artifact)} does not match the input of workflow ${name}: expected ${what}.`);
  }

  return { kind: declared.kind, projectId, path };
}
