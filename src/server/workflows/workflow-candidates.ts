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
import fs from 'node:fs';
import path from 'node:path';
import { codeRootsFor, workflowDescriptionFileName, WORKFLOW_CAPABILITY_NAME } from '../../shared/root-kinds.js';
import { RELEASE_FILE_READ_LIMIT, type ReleaseFileResult, type ReleaseService } from '../services/release.js';
import { DomainError } from '../services/tags.js';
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

/** The root of kind `workflow`, resolved by kind. */
function workflowRoot(): { id: string; dir: string } {
  const root = codeRootsFor(new Set([WORKFLOW_CAPABILITY_NAME])).find((r) => r.kind === 'workflow');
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
      if (!project || !deps.capabilitiesOfCopy(project.projectType)?.has(WORKFLOW_CAPABILITY_NAME)) return { kind: 'not-found' };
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
