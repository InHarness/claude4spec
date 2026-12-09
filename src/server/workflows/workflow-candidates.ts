/**
 * 2.1.129 — M66 (Workflow Runs) — the candidates of the workflow registry
 * (M66 `j50xaclv`, `9n0avtp1`): the projects of the workspace with the
 * `workflow` capability (M70), each read in ITS OWN context, per call.
 *
 * The capability is read from the type copy of the project's record (no
 * context is built for it); a project without `workflow` is no workflow and
 * never reaches the list. For a Workflow project the latest release (the
 * first of `listReleases`, latest first) is read through that project's
 * release service, and the description file through `readReleaseFile` at the
 * root of kind `workflow` — its id resolved by kind from the kind
 * declarations, never spelled.
 *
 * Another project's context is taken READY for one call, without waiting
 * (`withReleasedContext`); when it is not ready, the provider context (which
 * builds it) is asked. A Workflow project whose context cannot be had now is
 * left out of this call's candidates, with a warning.
 */
import { codeRootsFor, workflowDescriptionFileName, WORKFLOW_CAPABILITY_NAME } from '../../shared/root-kinds.js';
import type { ReleaseFileResult, ReleaseService } from '../services/release.js';
import type { WorkflowCandidate } from './workflow-list.js';

/** What the registry reads of a Workflow project's context. */
export interface WorkflowCandidateContext {
  cwd: string;
  releaseService?: ReleaseService;
}

type ReleasedCallOutcome<T> = { state: 'ready'; value: T } | { state: string | null; value?: undefined };

export interface WorkflowCandidateSourceDeps {
  /** The run project: its id and, when it is a Workflow project itself, its own context. */
  currentProjectId: string;
  currentContext: WorkflowCandidateContext;
  /** The workspace's project records, read per call. */
  workspaceProjects: () => readonly { id: string; projectType?: string }[];
  /** The capability set of a record's type copy; `null` for an unknown type. */
  capabilitiesOfCopy: (copy: string | undefined) => { has(name: string): boolean } | null;
  /** The display name of a project from its context's `config.json`; `null` when it has none. */
  nameOf: (ctx: WorkflowCandidateContext) => string | null;
  withReleasedContext?: <T>(
    projectId: string,
    call: (ctx: WorkflowCandidateContext, signal: AbortSignal) => Promise<T>,
  ) => Promise<ReleasedCallOutcome<T>>;
  providerContext?: (projectId: string) => Promise<WorkflowCandidateContext>;
  warn?: (message: string) => void;
}

/** The id of the root of kind `workflow`, resolved by kind. */
export function workflowRootId(): string {
  const root = codeRootsFor(new Set([WORKFLOW_CAPABILITY_NAME])).find((r) => r.kind === 'workflow');
  if (!root) throw new Error('the root-kind declarations hold no root of kind workflow');
  return root.id;
}

/** One Workflow project read in its context: the latest release and its description file, read now. */
async function candidateIn(id: string, ctx: WorkflowCandidateContext, nameOf: WorkflowCandidateSourceDeps['nameOf']): Promise<WorkflowCandidate> {
  const name = nameOf(ctx) ?? id;
  const latest = ctx.releaseService?.listReleases()[0];
  if (!latest || !ctx.releaseService) {
    return {
      workflowProject: id,
      name,
      release: null,
      readDescription: () => Promise.reject(new Error(`Workflow project '${id}' has no release`)),
    };
  }
  // Read while the context is held; the registry consumes the outcome after the call.
  let outcome: { result: ReleaseFileResult } | { error: unknown };
  try {
    outcome = { result: await ctx.releaseService.readReleaseFile(latest, workflowRootId(), workflowDescriptionFileName()) };
  } catch (error) {
    outcome = { error };
  }
  return {
    workflowProject: id,
    name,
    release: latest.name,
    readDescription: () => ('error' in outcome ? Promise.reject(outcome.error) : Promise.resolve(outcome.result)),
  };
}

/** The candidates of the registry, in workspace order. */
export async function workflowCandidates(deps: WorkflowCandidateSourceDeps): Promise<WorkflowCandidate[]> {
  const out: WorkflowCandidate[] = [];
  for (const project of deps.workspaceProjects()) {
    if (!deps.capabilitiesOfCopy(project.projectType)?.has(WORKFLOW_CAPABILITY_NAME)) continue;
    if (project.id === deps.currentProjectId) {
      out.push(await candidateIn(project.id, deps.currentContext, deps.nameOf));
      continue;
    }
    const released = deps.withReleasedContext
      ? await deps.withReleasedContext(project.id, (ctx) => candidateIn(project.id, ctx, deps.nameOf))
      : null;
    if (released?.state === 'ready' && released.value) {
      out.push(released.value);
      continue;
    }
    if (deps.providerContext) {
      try {
        out.push(await candidateIn(project.id, await deps.providerContext(project.id), deps.nameOf));
        continue;
      } catch (err) {
        (deps.warn ?? console.warn)(`[workflows] Workflow project '${project.id}' left out of the list: ${(err as Error).message}`);
        continue;
      }
    }
    (deps.warn ?? console.warn)(`[workflows] Workflow project '${project.id}' left out of the list: its context is not ready`);
  }
  return out;
}
