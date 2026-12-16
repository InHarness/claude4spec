/**
 * 2.1.77 — M57 `Project Type Capabilities (L19)`, the layer's runtime (how-mode).
 *
 * A CAPABILITY names a function a project may lack (never a project type). The
 * capability registry is the SUM of the `Wnoszone możliwości` tables of every
 * module (M57 `wd9engvy`): each name has exactly one owner, and two declarations
 * of one name are a registration error, not a precedence rule. The registry is
 * built in host code at process start, BEFORE the project-type registry, and is
 * validated there (M57 `rgkqgr2b`):
 *
 *  - every name in `Zależy od` is declared;
 *  - the dependency graph is acyclic;
 *  - every project-type entry names only declared capabilities, and its set is
 *    closed under dependencies ({@link CapabilityRegistry.assertTypeCapabilities}).
 *
 * A violation stops the server start with `PROJECT_TYPE_REGISTRY_INVALID` and the
 * name of the faulty declaration. There is no runtime check: declarations are static.
 *
 * What a module loses without a capability is said by its OWNER, not here; this
 * file only collects the declarations (name, owner, dependencies).
 */

import { CODE_ROOT_CAPABILITY_NAME, CODE_WRITE_CAPABILITY_NAME, WORKFLOW_CAPABILITY_NAME } from '../../shared/root-kinds.js';

export const PROJECT_TYPE_REGISTRY_INVALID = 'PROJECT_TYPE_REGISTRY_INVALID';

/** One row of a module's `Wnoszone możliwości` table. */
export interface CapabilityDeclaration {
  /** Kebab-case, unique across the host. Names a function, never a project type. */
  name: string;
  /** The module that wrote the row — the only module that says what disappears without it. */
  owner: string;
  /** `Zależy od` — the capabilities this one makes no sense without; `[]` for `—`. */
  dependsOn: readonly string[];
}

/** Start-time refusal of the capability or project-type registry (M57 `rgkqgr2b`, `91ci7cqx`). */
export class ProjectTypeRegistryError extends Error {
  readonly code = PROJECT_TYPE_REGISTRY_INVALID;
  /** The faulty declaration: a capability name, or a project-type slug. */
  readonly declaration: string;
  constructor(declaration: string, message: string) {
    super(`${PROJECT_TYPE_REGISTRY_INVALID}: ${declaration} — ${message}`);
    this.name = 'ProjectTypeRegistryError';
    this.declaration = declaration;
  }
}

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// ── the owners' declarations (one row each in this window) ──────────────────────

/**
 * 2.1.89 — M02 `6h6zkenb`: the roots of kind `pages` in full (the base root's
 * `roots[]` entry, its trees, the new-page button, the landing branches through
 * the base root, the `<current_page>` blocks). Every other capability of this
 * window depends on it.
 */
export const PAGES_CAPABILITY: CapabilityDeclaration = { name: 'pages', owner: 'M02', dependsOn: [] };
/** M13 `btrsmaos` — entity types in full. 2.1.89: depends on `pages`. */
export const ENTITIES_CAPABILITY: CapabilityDeclaration = { name: 'entities', owner: 'M13', dependsOn: ['pages'] };
/**
 * M21 `dcagtfpe` — briefs in full. 2.1.121: `Zależy od: —` — briefs live in the
 * Codebase project (M61), which has no `pages`.
 */
export const BRIEFS_CAPABILITY: CapabilityDeclaration = { name: 'briefs', owner: 'M21', dependsOn: [] };
/**
 * M01 `9t587fj1` — more than one root of each dynamic kind (`pages`, `sources`).
 * 2.1.169: `Zależy od: —` — the Codebase type (M61) carries it without `pages`.
 */
export const MULTI_ROOT_CAPABILITY: CapabilityDeclaration = { name: 'multi-root', owner: 'M01', dependsOn: [] };
/** M52 `0ay8qh6u` — exposing the project as a global skill. 2.1.89: depends on `pages`. */
export const SKILL_EXPOSURE_CAPABILITY: CapabilityDeclaration = {
  name: 'skill-exposure',
  owner: 'M52',
  dependsOn: ['pages'],
};

/**
 * 2.1.89 — M62 (`Wnoszone możliwości`): the `sources` kind with its root, the
 * code reads with the `code-tools` server and `/api/code`, the code viewer and
 * the `code_reader` value. `Zależy od: —`. Carried by the Codebase type (M61).
 */
export const CODE_ROOT_CAPABILITY_DECLARATION: CapabilityDeclaration = {
  name: CODE_ROOT_CAPABILITY_NAME,
  owner: 'M62',
  dependsOn: [],
};

/**
 * 2.1.103 — M65 (`Wnoszone możliwości`, `x2soqpwu`): brief implementation —
 * the `brief_implementation` value with its blocks, the `implementation-tools`
 * server, the `Implement` action on a brief and the `#implementation` card with
 * the `implementation.*` keys. `Zależy od: code-root`. Carried by the Codebase
 * type (M61).
 *
 * 2.1.115: it no longer brings the `/api/implementations` routes, the
 * implementation views or the `implementations` root kind — no root kind names
 * this capability, so it adds nothing to the agent turn's deny-list.
 *
 * 2.1.121 (M65 `u8q0d4zj` "Wdrożenie wymaga briefów"): it also depends on
 * `briefs` — the run reads its brief from the `briefs` root of its own project.
 */
export const CODE_WRITE_CAPABILITY_DECLARATION: CapabilityDeclaration = {
  name: CODE_WRITE_CAPABILITY_NAME,
  owner: 'M65',
  dependsOn: [CODE_ROOT_CAPABILITY_NAME, BRIEFS_CAPABILITY.name],
};

/**
 * 2.1.129 — M70 (`Wnoszone możliwości`, `oo6ingwv`): the `workflow` kind with
 * its root, the description operations with the `workflow-description-tools`
 * server and `/api/workflow-description`, the graph view and the
 * `workflow_editor` value. `Zależy od: —`.
 */
export const WORKFLOW_CAPABILITY_DECLARATION: CapabilityDeclaration = {
  name: WORKFLOW_CAPABILITY_NAME,
  owner: 'M70',
  dependsOn: [],
};

/**
 * 2.1.167 — M31 (`Wnoszone możliwości`, `z7kiyf02`): reading other projects of
 * the workspace from an agent turn — the `project` parameter of the read tools
 * and the step of admissibility of reading another project (`bblc0pf2`).
 * `Zależy od: —`. No project-type entry carries it yet.
 */
export const CROSS_PROJECT_READ_CAPABILITY_DECLARATION: CapabilityDeclaration = {
  name: 'cross-project-read',
  owner: 'M31',
  dependsOn: [],
};

/**
 * 2.1.176 — M10 (`Wnoszone możliwości`, `sr593wes`): plans in full — the
 * `plan-tools` server and every plan operation, the `/api/plans` routes, the
 * `create-plan` command and the `--plan` flag of `agent`, the plans list and
 * plan page, the `<current_plan>` block and the `plan-tools` line of
 * `<tooling>`; at other modules the `plans` entry of the artifact registry
 * (M36), the „Plans” item of OTHERS (M50). `Zależy od: —`.
 */
export const PLANS_CAPABILITY: CapabilityDeclaration = { name: 'plans', owner: 'M10', dependsOn: [] };

/**
 * 2.1.193 — M46 (`Wnoszone możliwości`, `3aj4w178`): delegating a turn to
 * another project of the workspace — the `project` parameter of
 * `runTransagent`. Without it `project` other than the current one is refused
 * with `PROJECT_DELEGATION_DENIED` (`qq84x14h`). `Zależy od: —`.
 */
export const CROSS_PROJECT_TRANSAGENT_CAPABILITY_DECLARATION: CapabilityDeclaration = {
  name: 'cross-project-transagent',
  owner: 'M46',
  dependsOn: [],
};

/** 2.1.193 — M66 (`Wnoszone możliwości`, `qys4shys`): the name of the dispatch capability. */
export const WORKFLOW_DISPATCH_CAPABILITY_NAME = 'workflow-dispatch';

/**
 * 2.1.193 — M66 (`Wnoszone możliwości`, `qys4shys`): an agent of a turn of the
 * project orders work running outside its turn — the `dispatch-tools` server
 * (start, resume with an answer and stop of a workflow run in a project of the
 * workspace, and the overview of a dispatched run) and the `<workflow_dispatch>`
 * block; per the owner's table also the `run-tools` server of M55 and the
 * `<remote_runs>` block. `Zależy od: —`. Which project types carry it is said
 * by their entries.
 */
export const WORKFLOW_DISPATCH_CAPABILITY_DECLARATION: CapabilityDeclaration = {
  name: WORKFLOW_DISPATCH_CAPABILITY_NAME,
  owner: 'M66',
  dependsOn: [],
};

/** The host's declarations, in registration order. */
export const HOST_CAPABILITY_DECLARATIONS: readonly CapabilityDeclaration[] = [
  PAGES_CAPABILITY,
  ENTITIES_CAPABILITY,
  BRIEFS_CAPABILITY,
  MULTI_ROOT_CAPABILITY,
  SKILL_EXPOSURE_CAPABILITY,
  CODE_ROOT_CAPABILITY_DECLARATION,
  CODE_WRITE_CAPABILITY_DECLARATION,
  WORKFLOW_CAPABILITY_DECLARATION,
  CROSS_PROJECT_READ_CAPABILITY_DECLARATION,
  PLANS_CAPABILITY,
  CROSS_PROJECT_TRANSAGENT_CAPABILITY_DECLARATION,
  WORKFLOW_DISPATCH_CAPABILITY_DECLARATION,
];

/** The validated capability registry. Immutable after construction. */
export class CapabilityRegistry {
  private readonly byName: ReadonlyMap<string, CapabilityDeclaration>;

  constructor(byName: ReadonlyMap<string, CapabilityDeclaration>) {
    this.byName = byName;
  }

  has(name: string): boolean {
    return this.byName.has(name);
  }

  get(name: string): CapabilityDeclaration | undefined {
    return this.byName.get(name);
  }

  names(): string[] {
    return [...this.byName.keys()];
  }

  list(): CapabilityDeclaration[] {
    return [...this.byName.values()];
  }

  /**
   * The third start check (M57 `rgkqgr2b`): a project-type entry names only
   * declared capabilities and its set is closed under `Zależy od`. Throws
   * {@link ProjectTypeRegistryError} naming the type entry. The type registry
   * (L20) calls it for every entry it registers.
   */
  assertTypeCapabilities(typeSlug: string, capabilities: readonly string[]): void {
    const set = new Set(capabilities);
    for (const c of capabilities) {
      const decl = this.byName.get(c);
      if (!decl) {
        throw new ProjectTypeRegistryError(typeSlug, `names undeclared capability "${c}"`);
      }
      for (const dep of decl.dependsOn) {
        if (!set.has(dep)) {
          throw new ProjectTypeRegistryError(
            typeSlug,
            `capability "${c}" depends on "${dep}", which the type's set does not contain`,
          );
        }
      }
    }
  }
}

/**
 * Builds and validates the capability registry. Throws
 * {@link ProjectTypeRegistryError} (code `PROJECT_TYPE_REGISTRY_INVALID`) naming
 * the faulty declaration: a non-kebab or duplicate name, an undeclared
 * dependency, or a dependency cycle.
 */
export function buildCapabilityRegistry(declarations: readonly CapabilityDeclaration[]): CapabilityRegistry {
  const byName = new Map<string, CapabilityDeclaration>();
  for (const d of declarations) {
    if (!KEBAB.test(d.name)) {
      throw new ProjectTypeRegistryError(d.name, `capability name is not kebab-case (owner ${d.owner})`);
    }
    const existing = byName.get(d.name);
    if (existing) {
      throw new ProjectTypeRegistryError(
        d.name,
        `capability is declared twice — by "${existing.owner}" and by "${d.owner}"`,
      );
    }
    byName.set(d.name, d);
  }
  for (const d of byName.values()) {
    for (const dep of d.dependsOn) {
      if (!byName.has(dep)) {
        throw new ProjectTypeRegistryError(d.name, `depends on undeclared capability "${dep}"`);
      }
    }
  }
  // Acyclicity — depth-first with a grey/black colouring; the first back edge
  // names the declaration that closes the cycle.
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (name: string, trail: string[]): void => {
    const s = state.get(name);
    if (s === 'done') return;
    if (s === 'visiting') {
      const cycle = [...trail.slice(trail.indexOf(name)), name].join(' → ');
      throw new ProjectTypeRegistryError(name, `capability dependencies form a cycle: ${cycle}`);
    }
    state.set(name, 'visiting');
    for (const dep of byName.get(name)!.dependsOn) visit(dep, [...trail, name]);
    state.set(name, 'done');
  };
  for (const name of byName.keys()) visit(name, []);
  return new CapabilityRegistry(byName);
}

/**
 * The host's capability registry — built once per process. The first call
 * validates; a faulty declaration throws and the server does not start.
 */
let hostRegistry: CapabilityRegistry | null = null;
export function hostCapabilityRegistry(): CapabilityRegistry {
  hostRegistry ??= buildCapabilityRegistry(HOST_CAPABILITY_DECLARATIONS);
  return hostRegistry;
}

/**
 * A project's capability set (M57 `rdztxzb8`): derived from its type, fixed for
 * the life of the project context, so a consumer may read it once, at build time.
 */
export type ProjectCapabilities = ReadonlySet<string>;

export function projectCapabilitySet(capabilities: readonly string[]): ProjectCapabilities {
  return Object.freeze(new Set(capabilities)) as ProjectCapabilities;
}

/** `true` when every name of `requires` is in the project's set — the shared active-row rule. */
export { satisfies } from '../../shared/project-types.js';
