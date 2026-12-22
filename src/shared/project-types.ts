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

// ── the requirement grammar (L19 `5r0h4h6i`) ─────────────────────────────────────

/** One group of a requirement: met when the set has ALL of its items. */
export type RequirementGroup = readonly string[];

/**
 * 2.2.26 (L19 `5r0h4h6i`, `Gramatyka wymagania`): a requirement is an
 * alternative of groups — met when ANY group is met. `[]` = no requirement.
 * Items are subjects or switches.
 */
export type Requirement = readonly RequirementGroup[];

/**
 * How a declaration writes a requirement: the grammar text (`pages | sources`,
 * `sources + briefs | pages`, `—` or empty = none), the legacy array of items
 * (one group: every item needed; `[]` = none) or the parsed groups.
 */
export type RequirementSpec = string | readonly string[] | Requirement;

/** A requirement that does not parse in the grammar. */
export class RequirementParseError extends Error {
  /** The text (or the rendered array) that did not parse. */
  readonly requirement: string;
  constructor(requirement: string, reason: string) {
    super(`requirement "${requirement}" does not parse: ${reason}`);
    this.name = 'RequirementParseError';
    this.requirement = requirement;
  }
}

const NO_REQUIREMENT = new Set(['', '—']);

/**
 * Parses the grammar text of a requirement (L19 `5r0h4h6i`): items joined by
 * `+` into groups, groups joined by `|`; `+` binds tighter, there are no
 * parentheses; `—` or an empty text is no requirement (`[]`). Throws
 * {@link RequirementParseError} on an empty group or item (`pages ||`,
 * `+ sources`), a parenthesis, or two items not joined by an operator.
 */
export function parseRequirement(text: string): Requirement {
  const t = text.trim();
  if (NO_REQUIREMENT.has(t)) return [];
  if (/[()]/.test(t)) throw new RequirementParseError(text, 'the grammar has no parentheses');
  const groups: RequirementGroup[] = [];
  for (const alternative of t.split('|')) {
    if (alternative.trim() === '') throw new RequirementParseError(text, 'an alternative is empty');
    const items: string[] = [];
    for (const raw of alternative.split('+')) {
      const item = raw.trim();
      if (item === '') throw new RequirementParseError(text, 'an item of a group is empty');
      if (/\s/.test(item)) throw new RequirementParseError(text, `"${item}" is two items without "+" or "|" between them`);
      if (NO_REQUIREMENT.has(item)) throw new RequirementParseError(text, '"—" is not an item');
      items.push(item);
    }
    groups.push(items);
  }
  return groups;
}

/**
 * Any written form of a requirement → its groups. The array of items is ONE
 * group (the `+`-only form of older declarations); an array of arrays is taken
 * as groups. Throws {@link RequirementParseError} on unparsable text, an empty
 * group, an empty item or a mixed array.
 */
export function normalizeRequirement(spec: RequirementSpec | undefined): Requirement {
  if (spec === undefined) return [];
  if (typeof spec === 'string') return parseRequirement(spec);
  if (spec.length === 0) return [];
  const rendered = (): string => JSON.stringify(spec);
  if (spec.every((x) => typeof x === 'string')) {
    const items = spec as readonly string[];
    if (items.some((i) => i.trim() === '')) throw new RequirementParseError(rendered(), 'an item of a group is empty');
    return [items];
  }
  if (spec.every((x) => Array.isArray(x))) {
    const groups = spec as Requirement;
    for (const g of groups) {
      if (g.length === 0) throw new RequirementParseError(rendered(), 'an alternative is empty');
      if (g.some((i) => typeof i !== 'string' || i.trim() === '')) {
        throw new RequirementParseError(rendered(), 'an item of a group is empty');
      }
    }
    return groups;
  }
  throw new RequirementParseError(rendered(), 'mixes items and groups');
}

/** Every item of every group, each once, in order of first appearance. */
export function requirementItems(spec: RequirementSpec | undefined): string[] {
  return [...new Set(normalizeRequirement(spec).flat())];
}

/** The requirement written back in the grammar; `—` for none. */
export function formatRequirement(spec: RequirementSpec | undefined): string {
  const groups = normalizeRequirement(spec);
  return groups.length === 0 ? '—' : groups.map((g) => g.join(' + ')).join(' | ');
}

/**
 * The conjunction of requirements (e.g. a context-type row's module
 * requirement and its own): every combination of one group from each. A
 * requirement that is none drops out.
 */
export function requirementAnd(...specs: ReadonlyArray<RequirementSpec | undefined>): Requirement {
  let acc: RequirementGroup[] | null = null;
  for (const spec of specs) {
    const groups = normalizeRequirement(spec);
    if (groups.length === 0) continue;
    acc = acc === null
      ? groups.map((g) => [...g])
      : acc.flatMap((a) => groups.map((g) => [...new Set([...a, ...g])]));
  }
  return acc ?? [];
}

/**
 * 2.1.77 (M57 `rdztxzb8`, M26 `vm9rajvn`): THE active-row rule — a settings row
 * (server field, client card or element) is active when the project's set
 * meets its `requires`. 2.2.26 (L19 `5r0h4h6i`, predicate „spełnia”): the set
 * meets a requirement when it contains in full ANY of its groups; no
 * requirement is always met. The one implementation: the server field
 * registry, the client card registry and the module gate all call it.
 */
export function satisfies(capabilities: ReadonlySet<string>, requires: RequirementSpec | undefined): boolean {
  const groups = normalizeRequirement(requires);
  return groups.length === 0 || groups.some((g) => g.every((c) => capabilities.has(c)));
}

/**
 * 2.2.26 (L19 `5r0h4h6i`, predicate „mieści się”): requirement `a` fits
 * within `b` when every set meeting `b` meets `a` too. Requirements are
 * monotone, so it is enough that each group of `b`, taken as a set, meets `a`;
 * `b` = none is met by the empty set, so only an `a` the empty set meets fits.
 */
export function fitsWithin(a: RequirementSpec | undefined, b: RequirementSpec | undefined): boolean {
  const groupsOfB = normalizeRequirement(b);
  if (groupsOfB.length === 0) return satisfies(new Set(), a);
  return groupsOfB.every((g) => satisfies(new Set(g), a));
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
