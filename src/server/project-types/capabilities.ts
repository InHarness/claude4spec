/**
 * 2.2.8 — the Capability Model's vocabulary: the SUBJECT registry (layer L24,
 * implemented by M77 `5vfx9tqw`, `v7127atc`) and the SWITCH registry (layer
 * L19, implemented by M57 `wd9engvy`, `rgkqgr2b`).
 *
 * A SUBJECT is a thing of a project, of the workspace or of the host that
 * operations act on (`pages`, `sources`, `threads`, …). A SWITCH is a trait of
 * a project that is not such a thing (`multi-root`, `skill-exposure`). Before
 * 2.2.8 both were flat "capabilities"; `code-root` became the subject
 * `sources`, `run-commands` the subject `commands`, and `code-write`,
 * `cross-project-read`, `cross-project-transagent` and `workflow-dispatch` are
 * gone (brief §1.1) — what they gated is now gated by subjects and by the cells
 * of the Access Model.
 *
 * Start order (M77 `5vfx9tqw`, M57 `wd9engvy`): subject registry → switch
 * registry → project-type registry. The subject registry stops the start with
 * `SUBJECT_REGISTRY_INVALID`, the switch and type registries with
 * `PROJECT_TYPE_REGISTRY_INVALID`, each naming the faulty declaration. There is
 * no runtime check: declarations are static and the vocabulary is fixed for
 * the life of the process (M77 `8v63zh7a`).
 *
 * The CAPABILITY MODEL of a project (M57 `rdztxzb8`) is the set of the type's
 * subjects, plus every subject with `inEveryType: yes`, plus the type's
 * switches ({@link CapabilityRegistry.modelOf}). It is fixed for the life of
 * the project context.
 *
 * 2.2.26 (L19 `5r0h4h6i`, M57 `rgkqgr2b`): every requirement — a subject's
 * and a switch's `Wymaga`, a module's, a settings field's and a context-type
 * value's — is written in ONE grammar: items joined by `+` into groups, groups
 * joined by `|` ({@link normalizeRequirement}). The array form of older
 * declarations is one group. The requirement graph has an edge to every item
 * of every group, so a cycle running through one alternative only is refused.
 */

import { KIND_DECLARATIONS, type RootKind } from '../../shared/root-kinds.js';
import {
  RequirementParseError,
  formatRequirement,
  normalizeRequirement,
  requirementItems,
  satisfies,
  type Requirement,
  type RequirementSpec,
} from '../../shared/project-types.js';
import {
  BRIEFS_SUBJECT,
  COMMANDS_SUBJECT,
  CONSULTATIONS_SUBJECT,
  ENTITIES_SUBJECT,
  HOST_SUBJECT,
  MULTI_ROOT_SWITCH,
  PAGES_SUBJECT,
  PATCHES_SUBJECT,
  PLANS_SUBJECT,
  PROJECTS_SUBJECT,
  RELEASES_SUBJECT,
  REMOTE_RUNS_SUBJECT,
  SHADOWS_SUBJECT,
  SKILL_EXPOSURE_SWITCH,
  SKILLS_SUBJECT,
  SOURCES_SUBJECT,
  THREADS_SUBJECT,
  WORKFLOW_RUN_STATES_SUBJECT,
  WORKFLOW_RUNS_SUBJECT,
  WORKFLOW_SUBJECT,
} from '../../shared/subjects.js';

export const PROJECT_TYPE_REGISTRY_INVALID = 'PROJECT_TYPE_REGISTRY_INVALID';
export const SUBJECT_REGISTRY_INVALID = 'SUBJECT_REGISTRY_INVALID';

/** Start-time refusal of the switch or project-type registry (M57 `rgkqgr2b`, `91ci7cqx`). */
export class ProjectTypeRegistryError extends Error {
  readonly code = PROJECT_TYPE_REGISTRY_INVALID;
  /** The faulty declaration: a switch name, or a project-type slug. */
  readonly declaration: string;
  constructor(declaration: string, message: string) {
    super(`${PROJECT_TYPE_REGISTRY_INVALID}: ${declaration} — ${message}`);
    this.name = 'ProjectTypeRegistryError';
    this.declaration = declaration;
  }
}

/** Start-time refusal of the subject registry (M77 `v7127atc`). */
export class SubjectRegistryError extends Error {
  readonly code = SUBJECT_REGISTRY_INVALID;
  /** The faulty declaration: a subject id. */
  readonly declaration: string;
  constructor(declaration: string, message: string) {
    super(`${SUBJECT_REGISTRY_INVALID}: ${declaration} — ${message}`);
    this.name = 'SubjectRegistryError';
    this.declaration = declaration;
  }
}

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// ── subjects (L24) ──────────────────────────────────────────────────────────────

/** L24 `3xqatxtd` — `project | workspace | host`. The subject's scope is not an operation's scope. */
export type SubjectScope = 'project' | 'workspace' | 'host';

/** One subject entry (L24 `3xqatxtd`). The entry names no actions: its cells follow from operation records. */
export interface SubjectDeclaration {
  /** Kebab-case, plural, English, unique; equal to the root kind for a subject with a root. `host` is reserved. */
  id: string;
  /** The one owner module — the module whose section carries the entry. */
  owner: string;
  scope: SubjectScope;
  /** The root kind whose declaration this subject owns; `null` = no root. */
  root: RootKind | null;
  /** Uniform artifact behaviour; allowed only with a root. */
  artifact: boolean;
  /** Every project type has the subject, and no type lists it. Always `true` for `workspace` / `host`. */
  inEveryType: boolean;
  /**
   * Subjects or switches the subject makes no sense without, in the
   * requirement grammar (an array = one group); forbidden with `inEveryType`.
   */
  requires: RequirementSpec;
  /**
   * 2.2.8 (M77 `v11xnvt3`, level 3) — the switches (or subjects) a TARGET
   * project must have for another project to read this subject from outside
   * (e.g. `skills` → `skill-exposure`: a project's skill package is readable
   * from elsewhere only when it is exposed). Not a requirement of the subject
   * itself, so it is allowed with `inEveryType`. Absent = none.
   */
  externalReadRequires?: readonly string[];
}

const subject = (
  id: string,
  owner: string,
  scope: SubjectScope,
  root: RootKind | null,
  artifact: boolean,
  inEveryType: boolean,
  requires: RequirementSpec = [],
  externalReadRequires?: readonly string[],
): SubjectDeclaration => ({
  id,
  owner,
  scope,
  root,
  artifact,
  inEveryType,
  requires,
  ...(externalReadRequires ? { externalReadRequires } : {}),
});

/**
 * The host's subjects (brief §1.2), in registration order. What disappears
 * without each one is said by its owner, not here.
 */
export const HOST_SUBJECT_DECLARATIONS: readonly SubjectDeclaration[] = [
  subject(PAGES_SUBJECT, 'M02', 'project', 'pages', false, false),
  subject(ENTITIES_SUBJECT, 'M13', 'project', 'entities', false, false, [PAGES_SUBJECT]),
  subject(PLANS_SUBJECT, 'M10', 'project', 'plans', true, false),
  subject(BRIEFS_SUBJECT, 'M21', 'project', 'briefs', true, false),
  subject(PATCHES_SUBJECT, 'M23', 'project', 'patches', true, false, [PAGES_SUBJECT]),
  subject(RELEASES_SUBJECT, 'M17', 'project', 'releases', false, true),
  // Read from outside only when the target exposes its skill (M77 `v11xnvt3` level 3).
  subject(SKILLS_SUBJECT, 'M52', 'project', 'skills', false, true, [], [SKILL_EXPOSURE_SWITCH]),
  subject(SOURCES_SUBJECT, 'M62', 'project', 'sources', false, false),
  subject(COMMANDS_SUBJECT, 'M68', 'project', null, false, false),
  subject(WORKFLOW_SUBJECT, 'M70', 'project', 'workflow', false, false),
  subject(WORKFLOW_RUNS_SUBJECT, 'M66', 'project', 'workflow-runs', false, true),
  // 2.2.30 (M66 `4s4i9ntm`) — a run's state, apart from its content; no root.
  subject(WORKFLOW_RUN_STATES_SUBJECT, 'M66', 'project', null, false, true),
  subject(THREADS_SUBJECT, 'M05', 'project', null, false, true),
  subject(CONSULTATIONS_SUBJECT, 'M11', 'project', null, false, true),
  subject(PROJECTS_SUBJECT, 'M31', 'workspace', null, false, true),
  subject(REMOTE_RUNS_SUBJECT, 'M55', 'workspace', null, false, true),
  subject(SHADOWS_SUBJECT, 'M56', 'workspace', null, false, true),
  // M77 `61dn4q96` — the host's registries and validators; reserved id.
  subject(HOST_SUBJECT, 'M77', 'host', null, false, true),
];

/** The validated subject registry. Immutable after construction; fixed for the life of the process. */
export class SubjectRegistry {
  private readonly byId: ReadonlyMap<string, SubjectDeclaration>;

  constructor(byId: ReadonlyMap<string, SubjectDeclaration>) {
    this.byId = byId;
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  get(id: string): SubjectDeclaration | undefined {
    return this.byId.get(id);
  }

  ids(): string[] {
    return [...this.byId.keys()];
  }

  list(): SubjectDeclaration[] {
    return [...this.byId.values()];
  }

  /** The subjects every project type has (`inEveryType: yes`), in registration order. */
  inEveryType(): string[] {
    return this.list()
      .filter((s) => s.inEveryType)
      .map((s) => s.id);
  }

  /** The subjects with `artifact: yes`, in registration order. */
  artifacts(): string[] {
    return this.list()
      .filter((s) => s.artifact)
      .map((s) => s.id);
  }
}

export interface BuildSubjectRegistryOptions {
  /**
   * The switch names a subject's `requires` may name besides subjects. The
   * switch registry is built after this one, so its names come from the
   * static declarations; default: {@link HOST_SWITCH_DECLARATIONS}.
   */
  switchNames?: readonly string[];
  /** The root-kind declarations the back-pointer is checked against; default: the host's. */
  kinds?: Readonly<Record<string, { subject?: string }>>;
}

/**
 * Builds and validates the subject registry (M77 `v7127atc`). Throws
 * {@link SubjectRegistryError} (`SUBJECT_REGISTRY_INVALID`) naming the faulty
 * declaration on: an id that is not kebab-case, a duplicate id, `host` declared
 * by anyone but as the host subject, a broken root back-pointer, `artifact` on
 * a subject without a root, a `workspace` / `host` subject with
 * `inEveryType: no`, `requires` on an `inEveryType` subject, an `inEveryType`
 * subject named in any `requires`, an unknown requirement, or a requirement
 * cycle.
 */
export function buildSubjectRegistry(
  declarations: readonly SubjectDeclaration[],
  options: BuildSubjectRegistryOptions = {},
): SubjectRegistry {
  const switchNames = new Set(options.switchNames ?? HOST_SWITCH_DECLARATIONS.map((s) => s.name));
  const kinds = options.kinds ?? (KIND_DECLARATIONS as Readonly<Record<string, { subject?: string }>>);
  const byId = new Map<string, SubjectDeclaration>();
  for (const d of declarations) {
    const fail = (message: string): never => {
      throw new SubjectRegistryError(d.id, message);
    };
    if (!KEBAB.test(d.id)) fail(`subject id is not kebab-case (owner ${d.owner})`);
    const existing = byId.get(d.id);
    if (existing) fail(`subject is declared twice — by "${existing.owner}" and by "${d.owner}"`);
    if (d.id === HOST_SUBJECT && d.scope !== 'host') fail('the id "host" is reserved for the host subject');
    if (d.scope === 'host' && d.id !== HOST_SUBJECT) fail('only the reserved subject "host" has the scope host');
    if (d.root !== null) {
      if (d.root !== d.id) fail(`a subject with a root carries the id of its root kind ("${d.root}")`);
      const kind = kinds[d.root];
      if (!kind) fail(`its root kind "${d.root}" is not declared`);
      // 2.2.8 (brief §1.3): the kind's `subject` is mandatory, so the
      // back-pointer is always there and must name this subject.
      const back = kind!.subject;
      if (back !== d.id) {
        fail(
          back === undefined
            ? `its root kind "${d.root}" names no subject`
            : `its root kind "${d.root}" points back to "${back}"`,
        );
      }
    }
    if (d.artifact && d.root === null) fail('artifact is allowed only on a subject with a root');
    if ((d.scope === 'workspace' || d.scope === 'host') && !d.inEveryType) {
      fail(`a ${d.scope} subject must have inEveryType: yes`);
    }
    let requirement: Requirement = [];
    try {
      requirement = normalizeRequirement(d.requires);
    } catch (err) {
      if (!(err instanceof RequirementParseError)) throw err;
      fail(err.message);
    }
    if (d.inEveryType && requirement.length > 0) fail('a subject in every type has no requirements');
    byId.set(d.id, d);
  }
  // A root kind pointing at a subject points at the subject whose root it is.
  for (const [kind, decl] of Object.entries(kinds)) {
    const back = decl.subject;
    if (back === undefined) continue;
    const s = byId.get(back);
    if (s && s.root !== kind) {
      throw new SubjectRegistryError(back, `root kind "${kind}" points to it, but its root is ${s.root === null ? 'none' : `"${s.root}"`}`);
    }
  }
  for (const d of byId.values()) {
    for (const r of requirementItems(d.requires)) {
      const required = byId.get(r);
      if (!required && !switchNames.has(r)) {
        throw new SubjectRegistryError(d.id, `requires "${r}", which is neither a declared subject nor a switch`);
      }
      if (required?.inEveryType) {
        throw new SubjectRegistryError(d.id, `requires "${r}", a subject in every type — never a requirement`);
      }
    }
    for (const r of d.externalReadRequires ?? []) {
      if (!byId.has(r) && !switchNames.has(r)) {
        throw new SubjectRegistryError(d.id, `its external read requires "${r}", which is neither a declared subject nor a switch`);
      }
    }
  }
  assertAcyclic(
    [...byId.keys()],
    (id) => requirementItems(byId.get(id)?.requires).filter((r) => byId.has(r)),
    (id, cycle) => new SubjectRegistryError(id, `subject requirements form a cycle: ${cycle}`),
  );
  return new SubjectRegistry(byId);
}

// ── switches (L19) ──────────────────────────────────────────────────────────────

/** One row of a module's `Wnoszone przełączniki` table (L19 `5r0h4h6i`). */
export interface SwitchDeclaration {
  /** Kebab-case, unique across the host and disjoint from the subject ids. Never a project type. */
  name: string;
  /** The module that wrote the row — the only module that says what disappears without it. */
  owner: string;
  /**
   * `Wymaga` — the requirement this one makes no sense without, in the
   * requirement grammar (`pages | sources`; an array = one group); `[]` or
   * `—` for none.
   */
  requires: RequirementSpec;
}

/** M01 `9t587fj1` — more than one root of a subject whose root has the source „konfiguracja”. */
export const MULTI_ROOT_SWITCH_DECLARATION: SwitchDeclaration = { name: MULTI_ROOT_SWITCH, owner: 'M01', requires: [] };
/** M52 — exposing the project as a global skill. Requires `pages`. */
export const SKILL_EXPOSURE_SWITCH_DECLARATION: SwitchDeclaration = {
  name: SKILL_EXPOSURE_SWITCH,
  owner: 'M52',
  requires: [PAGES_SUBJECT],
};

/** The host's switches, in registration order. */
export const HOST_SWITCH_DECLARATIONS: readonly SwitchDeclaration[] = [
  MULTI_ROOT_SWITCH_DECLARATION,
  SKILL_EXPOSURE_SWITCH_DECLARATION,
];

// ── the Capability Model registry ──────────────────────────────────────────────

/**
 * A subject or a switch, as the type registry and the requirement readers see
 * it; `requires` is the parsed requirement (groups; `[]` = none).
 */
export type CapabilityItem =
  | { kind: 'subject'; name: string; owner: string; requires: Requirement; inEveryType: boolean }
  | { kind: 'switch'; name: string; owner: string; requires: Requirement; inEveryType: false };

/**
 * The validated vocabulary of the Capability Model: the subject registry and
 * the switch registry. Immutable after construction.
 */
export class CapabilityRegistry {
  readonly subjects: SubjectRegistry;
  private readonly switchByName: ReadonlyMap<string, SwitchDeclaration>;

  constructor(subjects: SubjectRegistry, switches: ReadonlyMap<string, SwitchDeclaration>) {
    this.subjects = subjects;
    this.switchByName = switches;
  }

  /** `true` for a declared subject or switch. */
  has(name: string): boolean {
    return this.subjects.has(name) || this.switchByName.has(name);
  }

  isSubject(name: string): boolean {
    return this.subjects.has(name);
  }

  isSwitch(name: string): boolean {
    return this.switchByName.has(name);
  }

  /** A declared subject or switch. */
  get(name: string): CapabilityItem | undefined {
    const s = this.subjects.get(name);
    if (s) {
      return { kind: 'subject', name: s.id, owner: s.owner, requires: normalizeRequirement(s.requires), inEveryType: s.inEveryType };
    }
    const w = this.switchByName.get(name);
    if (w) return { kind: 'switch', name: w.name, owner: w.owner, requires: normalizeRequirement(w.requires), inEveryType: false };
    return undefined;
  }

  getSwitch(name: string): SwitchDeclaration | undefined {
    return this.switchByName.get(name);
  }

  /** Every subject id and switch name. */
  names(): string[] {
    return [...this.subjects.ids(), ...this.switchByName.keys()];
  }

  switches(): SwitchDeclaration[] {
    return [...this.switchByName.values()];
  }

  /**
   * The project-type check (M57 `rgkqgr2b`, `91ci7cqx`): a type names only
   * declared subjects and switches, never a subject in every type, and its set
   * (with the subjects in every type) meets the requirement of each of its
   * subjects and switches — some group in full (2.2.26).
   * Throws {@link ProjectTypeRegistryError} naming the type entry.
   */
  assertTypeCapabilities(typeSlug: string, items: readonly string[]): void {
    const set = this.modelOf(items);
    for (const c of items) {
      const item = this.get(c);
      if (!item) {
        throw new ProjectTypeRegistryError(typeSlug, `names "${c}", which is neither a declared subject nor a switch`);
      }
      if (item.inEveryType) {
        throw new ProjectTypeRegistryError(typeSlug, `names subject "${c}", which every type has — a type never lists it`);
      }
      if (!satisfies(set, item.requires)) {
        throw new ProjectTypeRegistryError(typeSlug, unmetRequirementMessage(`"${c}" requires`, item.requires, set));
      }
    }
  }

  /**
   * A requirement (of a module, a settings field or a context-type value)
   * names only subjects and switches — never a cell, an access entry or a
   * subject in every type (M57 `rgkqgr2b`). 2.2.26: it first parses in the
   * requirement grammar, and every item of every group is checked. Throws
   * {@link ProjectTypeRegistryError} naming `declaration`; returns the groups.
   */
  assertRequirement(declaration: string, requires: RequirementSpec | undefined): Requirement {
    const requirement = parseOrRefuse(declaration, requires);
    for (const r of requirementItems(requirement)) {
      // A cell (`subject:action`, wildcards included) is never a requirement item.
      if (r.includes(':')) {
        throw new ProjectTypeRegistryError(declaration, `requires "${r}", a cell — a requirement names only subjects and switches`);
      }
      const item = this.get(r);
      if (!item) {
        throw new ProjectTypeRegistryError(declaration, `requires "${r}", which is neither a declared subject nor a switch`);
      }
      if (item.inEveryType) {
        throw new ProjectTypeRegistryError(declaration, `requires "${r}", a subject in every type — never a requirement`);
      }
    }
    return requirement;
  }

  /**
   * The Capability Model of a project whose type lists `items` (its subjects
   * and switches): those items plus every subject in every type.
   */
  modelOf(items: readonly string[]): ProjectCapabilities {
    return projectCapabilitySet([...items, ...this.subjects.inEveryType()]);
  }
}

/**
 * Builds and validates the switch registry over a built subject registry
 * (M57 `wd9engvy`, `rgkqgr2b`). Throws {@link ProjectTypeRegistryError}
 * (`PROJECT_TYPE_REGISTRY_INVALID`) naming the faulty switch: a non-kebab or
 * duplicate name, a name equal to a subject id, an undeclared requirement, a
 * subject in every type as a requirement, or a cycle of the requirement graph
 * of subjects and switches.
 */
export function buildCapabilityRegistry(
  switches: readonly SwitchDeclaration[] = HOST_SWITCH_DECLARATIONS,
  subjects: SubjectRegistry = hostSubjectRegistry(),
): CapabilityRegistry {
  const byName = new Map<string, SwitchDeclaration>();
  for (const d of switches) {
    if (!KEBAB.test(d.name)) {
      throw new ProjectTypeRegistryError(d.name, `switch name is not kebab-case (owner ${d.owner})`);
    }
    if (subjects.has(d.name)) {
      throw new ProjectTypeRegistryError(d.name, `switch name collides with the subject id "${d.name}"`);
    }
    const existing = byName.get(d.name);
    if (existing) {
      throw new ProjectTypeRegistryError(d.name, `switch is declared twice — by "${existing.owner}" and by "${d.owner}"`);
    }
    byName.set(d.name, d);
  }
  for (const d of byName.values()) {
    for (const r of requirementItems(parseOrRefuse(d.name, d.requires))) {
      const s = subjects.get(r);
      if (!s && !byName.has(r)) {
        throw new ProjectTypeRegistryError(d.name, `requires "${r}", which is neither a declared subject nor a switch`);
      }
      if (s?.inEveryType) {
        throw new ProjectTypeRegistryError(d.name, `requires "${r}", a subject in every type — never a requirement`);
      }
    }
  }
  // Subjects may require switches too: the subject registry knew only the
  // static switch names, so every switch a subject requires must exist here.
  for (const s of subjects.list()) {
    for (const r of [...requirementItems(parseOrRefuse(s.id, s.requires)), ...(s.externalReadRequires ?? [])]) {
      if (!subjects.has(r) && !byName.has(r)) {
        throw new ProjectTypeRegistryError(s.id, `requires "${r}", which is neither a declared subject nor a switch`);
      }
    }
  }
  // Acyclicity of the whole requirement graph of subjects and switches, with
  // an edge to every item of every group (L19 `5r0h4h6i`): a cycle through one
  // alternative is enough to refuse.
  const requiresOf = (name: string): readonly string[] =>
    requirementItems(subjects.get(name)?.requires ?? byName.get(name)?.requires);
  assertAcyclic(
    [...subjects.ids(), ...byName.keys()],
    requiresOf,
    (name, cycle) => new ProjectTypeRegistryError(name, `requirements form a cycle: ${cycle}`),
  );
  return new CapabilityRegistry(subjects, byName);
}

/**
 * Parses `requires` of `declaration` in the requirement grammar; a requirement
 * that does not parse throws {@link ProjectTypeRegistryError} naming it.
 */
function parseOrRefuse(declaration: string, requires: RequirementSpec | undefined): Requirement {
  try {
    return normalizeRequirement(requires);
  } catch (err) {
    if (err instanceof RequirementParseError) throw new ProjectTypeRegistryError(declaration, err.message);
    throw err;
  }
}

/**
 * The refusal text of a requirement a set does not meet: for one group, the
 * first missing item (`requires "x", which the type's set does not contain`);
 * for alternatives, the whole requirement in the grammar.
 */
export function unmetRequirementMessage(subject: string, requires: RequirementSpec | undefined, set: ReadonlySet<string>): string {
  const groups = normalizeRequirement(requires);
  if (groups.length === 1) {
    const missing = groups[0]!.find((c) => !set.has(c));
    return `${subject} "${missing}", which the type's set does not contain`;
  }
  return `${subject} "${formatRequirement(groups)}", which the type's set does not meet`;
}

/** Depth-first with a grey/black colouring; the first back edge names the declaration that closes the cycle. */
function assertAcyclic(nodes: readonly string[], edges: (n: string) => readonly string[], error: (n: string, cycle: string) => Error): void {
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (name: string, trail: string[]): void => {
    const s = state.get(name);
    if (s === 'done') return;
    if (s === 'visiting') {
      const cycle = [...trail.slice(trail.indexOf(name)), name].join(' → ');
      throw error(name, cycle);
    }
    state.set(name, 'visiting');
    for (const dep of edges(name)) visit(dep, [...trail, name]);
    state.set(name, 'done');
  };
  for (const name of nodes) visit(name, []);
}

/**
 * The host's subject registry — built once per process, before the root, the
 * switch, the project-type and the context-type registries. A faulty
 * declaration throws and the server does not start.
 */
let hostSubjects: SubjectRegistry | null = null;
export function hostSubjectRegistry(): SubjectRegistry {
  hostSubjects ??= buildSubjectRegistry(HOST_SUBJECT_DECLARATIONS);
  return hostSubjects;
}

/**
 * The host's Capability Model registry (subjects + switches) — built once per
 * process, after the subject registry. The first call validates.
 */
let hostRegistry: CapabilityRegistry | null = null;
export function hostCapabilityRegistry(): CapabilityRegistry {
  hostRegistry ??= buildCapabilityRegistry(HOST_SWITCH_DECLARATIONS, hostSubjectRegistry());
  return hostRegistry;
}

/**
 * A project's Capability Model (M57 `rdztxzb8`): its subjects and switches,
 * fixed for the life of the project context, so a consumer may read it once,
 * at build time.
 */
export type ProjectCapabilities = ReadonlySet<string>;

/** A frozen set of the given names, as is — {@link CapabilityRegistry.modelOf} adds the subjects in every type. */
export function projectCapabilitySet(capabilities: readonly string[]): ProjectCapabilities {
  return Object.freeze(new Set(capabilities)) as ProjectCapabilities;
}

/** The Capability Model of a type listing `items`, against the host's registry. */
export function capabilityModelOf(items: readonly string[]): ProjectCapabilities {
  return hostCapabilityRegistry().modelOf(items);
}

/**
 * `satisfies` — `true` when the project's model contains some group of the
 * requirement in full (the shared active-row rule); `fitsWithin` — every set
 * meeting the second requirement meets the first; the grammar's parser.
 */
export {
  fitsWithin,
  normalizeRequirement,
  parseRequirement,
  requirementAnd,
  requirementItems,
  satisfies,
  type Requirement,
  type RequirementSpec,
} from '../../shared/project-types.js';
