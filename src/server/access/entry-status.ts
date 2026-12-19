/**
 * 2.2.8 (M64 `d6q5w2hz`, `ukz30svw`; M77 `q7663nq1`) — the status of one entry
 * of the access relation, computed on every read.
 *
 * An entry may name a project that is no longer — or never was — in the
 * workspace, a project not built yet, or one whose type lacks the subject the
 * card's package needs. None of it is a write error: the entry is saved and
 * stays in the file (a dangling entry, M64 `ukz30svw`), and its status says
 * what happened. This helper is the single chain every card of the access
 * relation reads (`#spec-projects`, `#skills`); a card only names its subject
 * and whether the target must have a release.
 *
 * Exactly one status, the first whose condition holds, in this order:
 *
 *  1. `not-in-workspace` — the id is not in the workspace's composition;
 *  2. `building`         — the project is queued or being built (also a
 *                          project of the composition without a state yet);
 *  3. `needs-activation` — the background build ended in «needs activation»;
 *  4. `failed`           — the build ended with an error (an unknown type or
 *                          a type mismatch included);
 *  5. `no-releases`      — the project is ready, and the type from the copy in
 *                          the project record lacks the card's subject, or the
 *                          card needs a release and the project has none;
 *  6. `ready`            — otherwise.
 *
 * A read without effects (M64 `nom564wa`): the inputs are the workspace record,
 * the read of the projects' states and what a READY context already knows —
 * no project is activated and no request is sent to one.
 */
import type { CodeSpecProjectStatus } from '../../shared/code-spec-projects.js';
import type { ProjectBuildState } from '../workspace/context-cache.js';
import type { ProjectCapabilities } from '../project-types/capabilities.js';

/** The statuses of an access entry — the M64 `d6q5w2hz` names. */
export type AccessEntryStatus = CodeSpecProjectStatus;

/** The composition's view of one project, as the workspace record holds it. */
export interface AccessEntryWorkspaceProject {
  id: string;
  /** The copy of the type in the project record; absent = `spec`. */
  projectType?: string;
}

export interface AccessEntryStatusInput {
  /** The workspace's composition. */
  workspaceProjects: readonly AccessEntryWorkspaceProject[];
  /** The projects' build states — the read of the workspace's project states. */
  states: ReadonlyMap<string, ProjectBuildState>;
  /** M57: the capability set of the type a record copy names; `null` for an unknown type. */
  capabilitiesOfCopy: (copyType: string | undefined) => ProjectCapabilities | null;
  /** The subject the card's package needs on the target (e.g. `pages`, `skills`); absent = none. */
  subject?: string;
  /**
   * The number of releases from the context of a READY project, without
   * waiting; `null` when not known. Given ⇒ a ready target needs at least one
   * release (`no-releases` otherwise); absent ⇒ releases are not checked.
   */
  readyReleaseCount?: (projectId: string) => number | null;
}

/** The status of the entry for `targetId` — the first condition of the chain that holds. */
export function accessEntryStatus(targetId: string, input: AccessEntryStatusInput): AccessEntryStatus {
  const project = input.workspaceProjects.find((p) => p.id === targetId);
  return accessEntryStatusOf(project, input);
}

/** The same chain for a project already looked up in the composition (`undefined` = absent). */
export function accessEntryStatusOf(
  project: AccessEntryWorkspaceProject | undefined,
  input: AccessEntryStatusInput,
): AccessEntryStatus {
  if (!project) return 'not-in-workspace';
  const state = input.states.get(project.id);
  if (state === undefined || state === 'queued' || state === 'building') return 'building';
  if (state === 'needs-activation') return 'needs-activation';
  if (state === 'failed') return 'failed';
  const caps = input.capabilitiesOfCopy(project.projectType);
  // An unknown type never builds to ready.
  if (!caps) return 'failed';
  if (input.subject !== undefined && !caps.has(input.subject)) return 'no-releases';
  if (input.readyReleaseCount) {
    const releases = input.readyReleaseCount(project.id);
    if (releases === null || releases < 1) return 'no-releases';
  }
  return 'ready';
}
