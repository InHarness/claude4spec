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
 *
 * 2.2.8 (M66 `j50xaclv`, `84y3pgo2`, `35o2s4hr`; M77 `q7663nq1`, `v11xnvt3`,
 * `3wkpfj2n`; brief §10.2): the run project sees only the Workflow projects
 * toward which its cell `workflow:dispatch` passes the access evaluation
 * (`access/evaluate.ts`). Every type has the cell `open`, so with no entry of
 * the relation every Workflow project is a candidate, as before; a `deny`
 * entry with the cell leaves the Workflow project of its target out of the
 * candidates — an unavailable one too — and a new start of it ends with
 * `403 ACCESS_DENIED` before the registry's availability conditions
 * ({@link admitWorkflowDispatch}).
 */
import fs from 'node:fs';
import path from 'node:path';
import { codeRootsFor, workflowDescriptionFileName } from '../../shared/root-kinds.js';
import { WORKFLOW_SUBJECT } from '../../shared/subjects.js';
import { RELEASE_FILE_READ_LIMIT, type ReleaseFileResult, type ReleaseService } from '../services/release.js';
import { DomainError } from '../services/tags.js';
import { evaluateAccess, type AccessDecision, type AccessSource } from '../access/evaluate.js';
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
  /**
   * 2.2.8 (M66 `j50xaclv`, M77 `sk51nzdg`): the run project as the access
   * evaluation sees it — its id, capabilities, the type's modes toward others
   * and its relation, read anew per call. Absent — no evaluation: every
   * Workflow project of the workspace is a candidate (fixtures).
   */
  dispatchSource?: () => AccessSource;
}

/**
 * 2.2.8 (M66 `j50xaclv`, `35o2s4hr`; M77 `v11xnvt3`, `3wkpfj2n`): the access
 * evaluation in `call` mode of the run project's cell `workflow:dispatch`
 * toward the Workflow project `workflowProject` — levels 1–3 (no turn: the
 * REST channel and the list have no row and no modifiers). The target level
 * passes: the caller asks only about a project that has the `workflow`
 * subject. A Workflow project equal to the run project is evaluated at home.
 */
export function workflowDispatchDecision(source: AccessSource, workflowProject: string): AccessDecision {
  return evaluateAccess({
    source,
    toward: { kind: 'others', projectId: workflowProject },
    subject: WORKFLOW_SUBJECT,
    action: 'dispatch',
    row: null,
    modifiers: null,
    mode: 'call',
  });
}

/** Is `projectType` the type copy of a Workflow project (the `workflow` capability)? */
function isWorkflowProject(deps: Pick<WorkflowCandidateSourceDeps, 'capabilitiesOfCopy'>, project: { projectType?: string } | undefined): boolean {
  return !!project && !!deps.capabilitiesOfCopy(project.projectType)?.has(WORKFLOW_SUBJECT);
}

/**
 * 2.2.8 (M66 `35o2s4hr`, M77 `3wkpfj2n`): the access check of a new start of
 * `workflowProject` — throws `ACCESS_DENIED` (403) when the run project's
 * `workflow:dispatch` does not pass toward it. Checked before the registry's
 * availability conditions (`WORKFLOW_NOT_RELEASED` →
 * `RELEASE_CONTENT_UNAVAILABLE` → `WORKFLOW_DESCRIPTION_INVALID`). An id that
 * is no Workflow project of the workspace is not evaluated: it stays
 * `WORKFLOW_NOT_FOUND` of the read. Without `dispatchSource` nothing is checked.
 */
export function admitWorkflowDispatch(deps: WorkflowCandidateSourceDeps, workflowProject: string): void {
  if (!deps.dispatchSource) return;
  const project = deps.workspaceProjects().find((p) => p.id === workflowProject);
  if (!isWorkflowProject(deps, project)) return;
  const decision = workflowDispatchDecision(deps.dispatchSource(), workflowProject);
  if (!decision.pass) throw decision.refusal;
}

/** The root of kind `workflow`, resolved by kind. */
function workflowRoot(): { id: string; dir: string } {
  const root = codeRootsFor(new Set([WORKFLOW_SUBJECT])).find((r) => r.kind === 'workflow');
  if (!root) throw new Error('the root-kind declarations hold no root of kind workflow');
  return root;
}

/** The id of the root of kind `workflow`, resolved by kind. */
export function workflowRootId(): string {
  return workflowRoot().id;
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

/**
 * 2.1.129 (M66 `1rjdg8u6`, `1pt9rpzs`) — which version of a Workflow
 * project's description a start reads: the latest release's marker, an
 * explicit marker SHA (a Remote Run's start, every resume), or the working
 * tree (a draft run, local only).
 */
export type WorkflowDescriptionVersion = { kind: 'latest' } | { kind: 'sha'; sha: string } | { kind: 'draft' };

/** The outcome of reading a Workflow project's description file. */
export type WorkflowDescriptionRead =
  /** The id is no project of the workspace with the `workflow` capability. */
  | { kind: 'not-found' }
  /** The Workflow project has no release (only for `latest`). */
  | { kind: 'not-released' }
  /** The file, with the release and its marker SHA it was read from (`null` for a draft). */
  | { kind: 'read'; release: string | null; releaseSha: string | null; file: ReleaseFileResult };

/**
 * The reader of a Workflow project's description a start uses, read in that
 * project's context, per call. A marker that is not in the history — of the
 * latest release, or an explicit SHA that is no marker of the project's
 * releases — throws `RELEASE_CONTENT_UNAVAILABLE`.
 */
export interface WorkflowDescriptionSource {
  read(workflowProject: string, version: WorkflowDescriptionVersion): Promise<WorkflowDescriptionRead>;
}

/** The description file in the working tree of a Workflow project (a draft run). */
function readDraftDescription(ctx: WorkflowCandidateContext): ReleaseFileResult {
  const abs = path.resolve(ctx.cwd, workflowRoot().dir, workflowDescriptionFileName());
  let buf: Buffer;
  try {
    buf = fs.readFileSync(abs);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return { kind: 'path-not-found' };
    throw err;
  }
  if (buf.includes(0)) return { kind: 'binary' };
  const truncated = buf.length > RELEASE_FILE_READ_LIMIT;
  return { kind: 'ok', content: (truncated ? buf.subarray(0, RELEASE_FILE_READ_LIMIT) : buf).toString('utf8'), truncated };
}

/** One read of the description in a Workflow project's context. */
async function readDescriptionIn(ctx: WorkflowCandidateContext, version: WorkflowDescriptionVersion): Promise<WorkflowDescriptionRead> {
  if (version.kind === 'draft') return { kind: 'read', release: null, releaseSha: null, file: readDraftDescription(ctx) };
  const service = ctx.releaseService;
  if (version.kind === 'latest') {
    const latest = service?.listReleases()[0];
    if (!service || !latest) return { kind: 'not-released' };
    const releaseSha = await service.releaseMarkerSha(latest);
    const file = await service.readReleaseFile(latest, workflowRootId(), workflowDescriptionFileName());
    return { kind: 'read', release: latest.name, releaseSha, file };
  }
  if (!service) {
    throw new DomainError('RELEASE_CONTENT_UNAVAILABLE', `the commit ${JSON.stringify(version.sha)} is not the marker of a release of this project`);
  }
  const { release, sha } = await service.releaseOfMarker(version.sha);
  const file = await service.readReleaseFile(release, workflowRootId(), workflowDescriptionFileName());
  return { kind: 'read', release: release.name, releaseSha: sha, file };
}

/**
 * 2.1.129 — the {@link WorkflowDescriptionSource} of the workspace, over the
 * same contexts as the registry's candidates: the run project's own context
 * when it is the Workflow project, another project's context taken ready for
 * the call, or the provider context. A project whose context cannot be had
 * now fails the read with an error (not a refusal).
 */
export function workflowDescriptionSource(deps: WorkflowCandidateSourceDeps): WorkflowDescriptionSource {
  return {
    async read(workflowProject, version) {
      const project = deps.workspaceProjects().find((p) => p.id === workflowProject);
      if (!project || !deps.capabilitiesOfCopy(project.projectType)?.has(WORKFLOW_SUBJECT)) return { kind: 'not-found' };
      if (project.id === deps.currentProjectId) return readDescriptionIn(deps.currentContext, version);
      // The outcome is carried out of the held context, so an error thrown inside reaches the caller as it is.
      const held = async (ctx: WorkflowCandidateContext) => {
        try {
          return { value: await readDescriptionIn(ctx, version) } as const;
        } catch (error) {
          return { error } as const;
        }
      };
      let outcome: { value: WorkflowDescriptionRead } | { error: unknown } | null = null;
      if (deps.withReleasedContext) {
        const released = await deps.withReleasedContext(project.id, (ctx) => held(ctx));
        if (released.state === 'ready' && released.value) outcome = released.value;
      }
      if (!outcome && deps.providerContext) outcome = await held(await deps.providerContext(project.id));
      if (!outcome) throw new Error(`the context of Workflow project '${project.id}' is not ready`);
      if ('error' in outcome) throw outcome.error;
      return outcome.value;
    },
  };
}

/** The candidates of the registry, in workspace order. */
export async function workflowCandidates(deps: WorkflowCandidateSourceDeps): Promise<WorkflowCandidate[]> {
  const out: WorkflowCandidate[] = [];
  // 2.2.8 (M66 `j50xaclv`): the relation as it is now, read once per call.
  const source = deps.dispatchSource?.();
  for (const project of deps.workspaceProjects()) {
    if (!isWorkflowProject(deps, project)) continue;
    // 2.2.8 (M66 `j50xaclv`, `84y3pgo2`): a Workflow project toward which
    // `workflow:dispatch` fails is no candidate — left out before its context is read.
    if (source && !workflowDispatchDecision(source, project.id).pass) continue;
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
