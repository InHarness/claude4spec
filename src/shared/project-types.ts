/**
 * 2.1.77 (M57 L4, DTO `project-type-list-response`): the answer of
 * `GET /api/workspace/project-types` — the project-type registry in registry
 * order (2.1.86: ascending by each entry's position), for the type cards of the
 * create-project page, the type groups of the project lists (their headers
 * and their order) and (2.1.150) the type rail's buttons (icon, rail label and
 * order). It carries descriptive data only: neither the prompt
 * description, nor the capability set, nor the position — the array order is
 * the only carrier of the order, and the client keeps it as it comes.
 */
export interface ProjectTypeCard {
  /** The type's slug, kebab-case; the `projectType` value at registration. */
  slug: string;
  /** The type's name, in English; the type card and the type's group header. */
  name: string;
  /** The description for the user, in English. */
  description: string;
  /**
   * 2.1.150: the name of a `lucide-react` icon component, PascalCase. The
   * server does not validate it; the client draws an unknown name as a neutral
   * icon.
   */
  icon: string;
  /** 2.1.150: the rail label, a short English literal of at most 10 characters. */
  railLabel: string;
}

/**
 * 2.2.8 (L20 `0ws3sjd4`, M77 `9ck78djl`): the mode a project type gives a cell
 * towards other projects. `open` — the cell holds towards every project of the
 * workspace (a relation may exclude some); `pick` — towards none until a
 * relation names a project; `none` — never, and no relation can switch it on.
 * A cell with the action `write` has at most `pick`.
 */
export type CellMode = 'open' | 'pick' | 'none';

/** 2.2.8: the actions of a cell `subject:action`. */
export type CellAction = 'read' | 'write' | 'dispatch';

export const CELL_ACTIONS: readonly CellAction[] = ['read', 'write', 'dispatch'];
export const CELL_MODES: readonly CellMode[] = ['open', 'pick', 'none'];

/**
 * 2.2.8 (L20 `Możliwości`): the three fields of a type entry's capabilities.
 *  - `subjects` — declared subject ids, never a subject in every type;
 *  - `switches` — declared switch names;
 *  - `others` — the modes towards other projects, keyed by the cell literal
 *    `subject:action` (wildcards `subject:*`, `*:action`, `*:*`; the more
 *    specific key wins). A cell not listed has `none`.
 * Empty lists are valid.
 */
export interface ProjectTypeCapabilities {
  subjects: readonly string[];
  switches: readonly string[];
  others: Readonly<Record<string, CellMode>>;
}

/**
 * 2.2.8: the mode a type's `others` table gives the cell `subject:action` —
 * the most specific entry wins (`subject:action`, then `subject:*`, then
 * `*:action`, then `*:*`); a cell not covered has `none`.
 */
export function cellModeOf(
  others: Readonly<Record<string, CellMode>>,
  subject: string,
  action: CellAction,
): CellMode {
  return (
    others[`${subject}:${action}`] ?? others[`${subject}:*`] ?? others[`*:${action}`] ?? others['*:*'] ?? 'none'
  );
}

export interface ProjectTypeListResponse {
  /** The registry's entries, one per type, ascending by position. */
  types: ProjectTypeCard[];
}

/**
 * 2.1.77 (M57 `rdztxzb8`, M26 `vm9rajvn`): THE active-row rule — a settings row
 * (server field, client card or element) is active when every capability its
 * `requires` names is in the project's set. The one implementation: the server
 * field registry and the client card registry both call it.
 */
export function satisfies(capabilities: ReadonlySet<string>, requires: readonly string[] | undefined): boolean {
  return (requires ?? []).every((c) => capabilities.has(c));
}

/**
 * 2.1.77 (dto `add-project-request`): the body of `POST /api/workspace/projects`.
 * `projectType` present = the new-project path (the directory must have no
 * `config.json`; the type goes to the activation's bootstrap set and to the
 * record's copy); absent = the existing-directory path (the directory must have
 * `config.json`; the type comes from it, no key = Specification). A slug
 * outside the type registry → `PROJECT_TYPE_UNKNOWN`.
 */
export interface AddProjectRequest {
  cwd: string;
  projectType?: string;
}

/**
 * 2.1.199 (M31 `xrgmq6y3`): the best-effort commit of `workspace.json` after a
 * composition change from the interface — the statuses of the release's
 * `gitSync`, without `recovery`. `skipped` = the workspace repository's gate
 * did not pass (unborn or detached HEAD).
 */
export type WorkspaceCompositionGitSync = {
  status: 'committed' | 'nothing-to-commit' | 'skipped' | 'error';
  sha?: string;
  branch?: string;
  message?: string;
};

/**
 * 2.1.199 (M31 `xrgmq6y3`): the best-effort push of the current branch after
 * the composition commit — the statuses of the release's `gitPush`, without
 * `recovery`; it follows only a `committed` `gitSync`.
 */
export type WorkspaceCompositionGitPush = {
  status: 'pushed' | 'nothing-to-push' | 'skipped' | 'no-upstream' | 'error';
  branch?: string;
  message?: string;
};

/**
 * dto `add-project-response`: the stored id the UI navigates to
 * (`/p/<projectId>/`). 2.1.199: `gitSync`/`gitPush` — the commit and push of
 * `workspace.json`; `null` without a workspace repository. Additive.
 */
export interface AddProjectResponse {
  projectId: string;
  gitSync?: WorkspaceCompositionGitSync | null;
  gitPush?: WorkspaceCompositionGitPush | null;
}

/**
 * dto `remove-project-response`: the answer of `DELETE
 * /api/workspace/projects/:id`, the same for detach and purge — the projects
 * left (the UI listing's rows: `id`, `name`, the directory, …; its contract is
 * deferred with the switcher API), the suggested redirect target and
 * (2.1.199) the commit and push of `workspace.json`; `null` without a
 * workspace repository.
 */
export interface RemoveProjectResponse {
  projects: Array<{ id: string; name: string } & Record<string, unknown>>;
  redirectProjectId: string | null;
  gitSync?: WorkspaceCompositionGitSync | null;
  gitPush?: WorkspaceCompositionGitPush | null;
}
