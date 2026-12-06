/**
 * 2.1.93 — M64 Code Spec Projects: the owning core of the `list_code_spec_projects`
 * operation (spec-operation `list-code-spec-projects`, L3 posture one). One
 * function per operation: the REST route (`GET /api/code-spec-projects`) only
 * maps its answer into `{ data }`.
 *
 * ## The list (M64 `88s95dfu`)
 *
 * An entry is the `id` of a project of the same workspace, written in the code
 * project's `code.specProjects`. The list is ordered; its order is the file's.
 * A duplicate counts once (its first position), the current project's id is
 * skipped (M64 `x55i1srr`).
 *
 * ## The status of an entry (M64 `d6q5w2hz`)
 *
 * Exactly one status, the first whose condition holds, checked in this order:
 *
 *  1. `not-in-workspace` — the id is not in the workspace's composition;
 *  2. `building`         — the project is in the queue or being built;
 *  3. `needs-activation` — the background build ended in «needs activation»;
 *  4. `failed`           — the build ended with an error (an unknown type or a
 *                          type mismatch included);
 *  5. `no-releases`      — the project is ready, and the type from the copy in
 *                          the project record lacks `pages` or the project has
 *                          no release: no brief window can be built from it;
 *  6. `ready`            — the project is ready, has `pages` and at least one release.
 *
 * 2.1.121 (M64 `d6q5w2hz`): `no-releases` replaces `no-briefs` and is checked
 * after the build states; the candidates are the projects whose type has
 * `pages` (no longer `briefs`).
 *
 * ASSUMPTION:dev-9301 — a copy naming a type the current version does not know
 * has no known capability set: such an entry falls through to its build state
 * (`failed`, the unknown type being a build error, or `building` while it is
 * queued). A project of the composition the cache has no state for yet
 * (registered, not yet queued) is `building`: the registration queues it.
 *
 * ## A read without effects (M64 `nom564wa`)
 *
 * The operation activates no project and sends no request to any project: the
 * build state comes from the read of the workspace's project states (2.1.95:
 * `readStates` — the queue order untouched, except that a project in the error
 * state past its failed-build window goes to the END of the queue, so its build
 * is retried without activation), the name and the number of releases (for
 * `no-releases`, 2.1.121) only from the context of a READY project, without
 * waiting; the capability set from the type
 * registry for the type from the copy in the record (M57 `y7od19e7`), without
 * opening the project. The answer waits for no build.
 *
 * 2.1.116 (M64 `nom564wa`): the guarantee — a spec project is activated only
 * by a person opening it, or by the workspace readiness (M31 `m06sqld7`,
 * `GET /api/workspace/readiness`, `c4s wait-ready`), which activates every
 * project of the home's repository in «needs activation». Nothing in this
 * module is a third path.
 *
 * 2.1.116: a declared spec project needs no confirmation on the machine — an
 * entry carries no `confirmed` field (it had one from 2.1.95 on).
 */
import type {
  CodeSpecProjectCandidate,
  CodeSpecProjectRow,
  CodeSpecProjectsResponse,
  CodeSpecProjectStatus,
} from '../../shared/code-spec-projects.js';
import type { ProjectBuildState } from '../workspace/context-cache.js';
import type { ProjectCapabilities } from '../project-types/capabilities.js';
import { PAGES } from '../project-types/resolve.js';
import { DEFAULT_PROJECT_TYPE } from '../config.js';

/** The composition's view of one project, as the workspace record holds it. */
export interface CodeSpecWorkspaceProject {
  id: string;
  /** The copy of the type in the project record; absent = `spec`. */
  projectType?: string;
}

export interface ListCodeSpecProjectsInput {
  /** The current (code) project's id — skipped in the list and among candidates. */
  currentProjectId: string;
  /** `code.specProjects` as the config file holds it, read at this call (`per-operacja`). */
  specProjects: readonly string[];
  /** The workspace's composition, in its order. */
  workspaceProjects: readonly CodeSpecWorkspaceProject[];
  /** The projects' build states — the read of the workspace's project states, no request to any project (M31 `m31ctx001`). */
  states: ReadonlyMap<string, ProjectBuildState>;
  /** The name from the context of a ready project, without waiting; `null` otherwise. */
  readyName: (projectId: string) => string | null;
  /**
   * 2.1.121 (M64 `nom564wa`): the number of releases from the context of a
   * ready project, without waiting and without a request to it; `null` when
   * not known (not ready, or a context without releases). `null` for a ready
   * project reads as no release. Absent ⇒ not known for any project.
   */
  readyReleaseCount?: (projectId: string) => number | null;
  /** M57: the capability set of the type a record copy names; `null` for an unknown type. */
  capabilitiesOfCopy: (copyType: string | undefined) => ProjectCapabilities | null;
}

/** The status of one entry — the first condition of M64 `d6q5w2hz` that holds. */
function statusOf(
  project: CodeSpecWorkspaceProject | undefined,
  input: ListCodeSpecProjectsInput,
): CodeSpecProjectStatus {
  if (!project) return 'not-in-workspace';
  const state = input.states.get(project.id);
  if (state === undefined || state === 'queued' || state === 'building') return 'building';
  if (state === 'needs-activation') return 'needs-activation';
  if (state === 'failed') return 'failed';
  const caps = input.capabilitiesOfCopy(project.projectType);
  // An unknown type never builds to ready.
  if (!caps) return 'failed';
  if (!caps.has(PAGES)) return 'no-releases';
  const releases = input.readyReleaseCount?.(project.id) ?? null;
  if (releases === null || releases < 1) return 'no-releases';
  return 'ready';
}

export function listCodeSpecProjects(input: ListCodeSpecProjectsInput): CodeSpecProjectsResponse {
  const composition = new Map(input.workspaceProjects.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const projects: CodeSpecProjectRow[] = [];
  for (const id of input.specProjects) {
    if (id === input.currentProjectId || seen.has(id)) continue;
    seen.add(id);
    const project = composition.get(id);
    const status = statusOf(project, input);
    projects.push({
      id,
      // A `no-releases` entry is a built project too: its name is known (2.1.121).
      name: status === 'ready' || status === 'no-releases' ? input.readyName(id) : null,
      projectType: project ? (project.projectType ?? DEFAULT_PROJECT_TYPE) : null,
      status,
    });
  }

  const candidates: CodeSpecProjectCandidate[] = [];
  for (const project of input.workspaceProjects) {
    if (project.id === input.currentProjectId || seen.has(project.id)) continue;
    const caps = input.capabilitiesOfCopy(project.projectType);
    if (!caps?.has(PAGES)) continue;
    candidates.push({
      id: project.id,
      name: input.states.get(project.id) === 'ready' ? input.readyName(project.id) : null,
      projectType: project.projectType ?? DEFAULT_PROJECT_TYPE,
    });
  }
  return { projects, candidates };
}
