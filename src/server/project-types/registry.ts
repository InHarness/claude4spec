/**
 * 2.1.77 — M57 `Project Type (L20)`, the layer's runtime (how-mode).
 *
 * The project-type registry is the SUM of the type modules' entries, registered
 * statically in host code (M57 `5j5aunoy`). 2.1.86: its order is ascending by
 * each entry's `position`, never the registration order. It is built at process start, AFTER the subject and switch registries, and every entry
 * is validated there (M57 `91ci7cqx`):
 *
 *  - the slug is unique and kebab-case;
 *  - 2.1.86: the position is a positive integer, unique in the registry;
 *  - 2.1.150: the icon is non-empty (its name is not checked against
 *    `lucide-react`); the rail label is non-empty and at most 10 characters;
 *  - 2.2.8: every item of `capabilities.subjects` is a declared subject, never
 *    a subject in every type, every item of `capabilities.switches` a declared
 *    switch, and the set is closed under requirements (L19 `rgkqgr2b`); the
 *    requirements are declared and acyclic — checked once, when the switch
 *    registry is built over the subject registry, before this one;
 *  - 2.2.8: every cell of `capabilities.others` names a declared subject whose
 *    scope is not `host` (or `*`) and the action `read`, `write` or
 *    `dispatch` (or `*`), its mode is `open`, `pick` or `none`; an explicit
 *    `write` cell (`subject:write`, `*:write`) has at most `pick`, and
 *    (2.2.36) every `write` cell has at most `pick` in its EFFECTIVE mode
 *    (`cellModeOf`: `subject:action` > `subject:*` > `*:action` > `*:*`): a
 *    wildcard `open` is valid only when a more specific `pick` / `none` entry
 *    covers each `write` cell it reaches. A type wildcard never covers a
 *    subject of scope `host` (an explicit entry naming one is refused);
 *  - every type key is declared in the project settings layer, and the type's
 *    set satisfies its requirement (2.2.26: `satisfies` over the groups of the
 *    requirement grammar — some group in full); the refusal names the entry
 *    and the key;
 *  - 2.2.26: every key of the plugin activation filter is declared in the
 *    project settings layer, the type's set satisfies its requirement and
 *    `context-rebuild` is among its effect classes; `— brak` (`null`) passes;
 *    the refusal names the entry and the key;
 *  - every type step writes type keys only, and a step replacing a common step
 *    writes every key of the replaced step;
 *  - 2.1.89: starter content `— brak` (`null`) is allowed; a set without
 *    `pages` requires `— brak`, a set with `pages` requires a template;
 *  - the starter-content template's placeholders name common onboarding keys or
 *    type keys (checked only for a template); 2.2.36: a placeholder follows
 *    {@link STARTER_PLACEHOLDER}, a brace with other content is literal text
 *    and is not checked.
 *
 * A violation stops the server start with `PROJECT_TYPE_REGISTRY_INVALID`. There
 * is no runtime check (the final onboarding write is common and does not know
 * which step fed it).
 *
 * The entry is handed out (M57 `y7od19e7`) as: the type list (slug, name, user
 * description, 2.1.150: icon and rail label) for the create-project page, the
 * type-grouped project lists and the type rail; the subjects and switches for
 * activation and (2.1.93) for the code project's list of specification
 * projects (M64), which reads them for the type from the copy in the project
 * record, without opening the project ({@link ProjectTypeRegistry.typeOfCopy});
 * 2.2.8: the modes of the cells towards others for the Access Model (M77), also
 * for a project that is not active; the
 * starter content (possibly `— brak`) for activation; onboarding steps and type
 * keys for the wizard; the prompt description for the body of the `<project>`
 * prompt block.
 */
import { hasEffect, type FieldRegistry } from '../settings/field-registry.js';
import type { PluginManifest } from '../../shared/plugin-host/manifest.js';
import { buildFieldRegistry } from '../settings/registry.js';
import {
  CELL_ACTIONS,
  CELL_MODES,
  cellModeOf,
  type CellMode,
  formatRequirement,
  normalizeRequirement,
  satisfies,
  type ProjectTypeCapabilities,
  type ProjectTypeCard,
} from '../../shared/project-types.js';
import {
  ProjectTypeRegistryError,
  hostCapabilityRegistry,
  unmetRequirementMessage,
  type CapabilityRegistry,
  type ProjectCapabilities,
} from './capabilities.js';
import { PAGES_SUBJECT } from '../../shared/subjects.js';
import { DEFAULT_PROJECT_TYPE } from '../config.js';
import { HOST_PROJECT_TYPE_ENTRIES } from './entries.js';
import { assertRequirementDeclarations } from './module-requirements.js';
import {
  COMMON_ONBOARDING_STEPS,
  type CommonOnboardingStep,
  type ProjectTypeOnboarding,
} from '../../shared/onboarding-steps.js';

/**
 * 2.1.77 (M16 `czn353hw`, L20 `Onboarding typu`): the wizard's common steps and
 * the type-step model are shared with the wizard frame in the browser.
 */
export {
  COMMON_ONBOARDING_STEPS,
  type CommonOnboardingStep,
  type ProjectTypeOnboarding,
  type ProjectTypeStep,
} from '../../shared/onboarding-steps.js';

export type { CellMode, ProjectTypeCapabilities } from '../../shared/project-types.js';

/** L20 `Zawartość startowa`. */
export interface ProjectTypeStarterContent {
  /** The starter page, relative to the base root. */
  path: string;
  /** The template, verbatim; `{key}` placeholders name onboarding keys. */
  template: string;
  /** Keys the activation sets to a value pointing at this page. */
  entryKeys: readonly string[];
}

/**
 * 2.2.26 (L20 `Filtr aktywacji pluginów`): the predicate's verdict — pass, or
 * reject with a literal English reason the project settings UI shows.
 */
export type PluginActivationVerdict = { pass: true } | { pass: false; reason: string };

/** 2.2.26: what the predicate reads of a plugin manifest — its contributions only, never the package name. */
export type PluginActivationManifest = Pick<PluginManifest, 'contributes'>;

/**
 * 2.2.26 (L20 `Filtr aktywacji pluginów`, M57 `91ci7cqx`, `y7od19e7`): the
 * plugin activation filter of a type. `keys` are the project config keys the
 * predicate reads — each declared in the project settings layer, its
 * requirement met by the type's set, with `context-rebuild` among its effect
 * classes. The predicate reads only `contributes.*`. M57 validates and hands
 * the filter out; the project plugin host (M13) calls it when building
 * `ProjectContext`.
 */
export interface PluginActivationFilter {
  keys: readonly string[];
  predicate(
    manifest: PluginActivationManifest,
    keyValues: Readonly<Record<string, unknown>>,
  ): PluginActivationVerdict;
}

/** One entry of the type registry — the L20 schema, nothing more (M57 `gd3ct7xo`). */
export interface ProjectTypeEntry {
  /** Kebab-case, immutable after the first release; the `projectType` value. */
  slug: string;
  /** Literal English name, shown on the type card and as the type's group header on project lists. */
  name: string;
  /** Literal English description for the user (the type card). */
  description: string;
  /**
   * 2.1.86: the registry orders types ascending by it. A positive integer,
   * unique in the registry; set with gaps (10, 20, 30…) so a new type can sit
   * between existing ones without renumbering.
   */
  position: number;
  /**
   * 2.1.150: the name of a `lucide-react` icon component, PascalCase; required,
   * non-empty. The server does not check that the icon exists.
   */
  icon: string;
  /**
   * 2.1.150: a short English label under the icon on the type rail, usually
   * plural; required, non-empty, at most 10 characters.
   */
  railLabel: string;
  /** The text the `<project>` prompt block gives the agent verbatim as its body (M57 `7ngvgv5z`). */
  promptDescription: string;
  /**
   * 2.2.8 (L20 `Możliwości`): the type's subjects (never a subject in every
   * type), its switches and the modes of its cells towards other projects;
   * empty lists are valid. The project's Capability Model is the subjects and
   * switches plus the subjects in every type ({@link CapabilityRegistry.modelOf});
   * the modes stay out of it.
   */
  capabilities: ProjectTypeCapabilities;
  /**
   * 2.2.26 (L20 `Filtr aktywacji pluginów`): `null` is `— brak` — the type
   * passes every plugin. An absent field reads as `null`
   * ({@link pluginActivationFilterOf}).
   */
  pluginActivationFilter?: PluginActivationFilter | null;
  onboarding: ProjectTypeOnboarding | null;
  starterContent: ProjectTypeStarterContent | null;
}

/** 2.2.26: the plugin activation filter of an entry; `null` for `— brak`. */
export function pluginActivationFilterOf(entry: Pick<ProjectTypeEntry, 'pluginActivationFilter'>): PluginActivationFilter | null {
  return entry.pluginActivationFilter ?? null;
}

/** 2.2.8: the subjects and switches a type entry names — the items of its Capability Model it lists. */
export function typeItemsOf(entry: {
  capabilities: Pick<ProjectTypeCapabilities, 'subjects' | 'switches'>;
}): string[] {
  return [...entry.capabilities.subjects, ...entry.capabilities.switches];
}

/**
 * 2.2.8 (M57 `y7od19e7`, M01 `u6mmds6k`): what a read of a type hands out —
 * the Capability Model, the type's subjects and switches, and the modes of its
 * cells towards other projects.
 */
export interface ProjectTypeReading {
  /** The Capability Model: subjects + switches + the subjects in every type. */
  capabilities: ProjectCapabilities;
  subjects: readonly string[];
  switches: readonly string[];
  others: Readonly<Record<string, CellMode>>;
}

export interface ProjectTypeRegistryDeps {
  capabilities: CapabilityRegistry;
  /** The project settings layer — the declared config keys and their `requires`. */
  fields: FieldRegistry;
  commonSteps?: readonly CommonOnboardingStep[];
}

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/**
 * 2.2.36 (M01 `qi8w2tmj`, brief §4c): the ONE start-page placeholder grammar,
 * shared by startup validation (below) and activation
 * (`fillStarterPlaceholders` in `workspace/bootstrap.ts`). A placeholder is
 * `{key}`, `key` a dotted `config.json` key path whose segments consist of
 * letters, digits and `-`. A brace with any other content (`{foo_bar}`,
 * `{ x }`, `{}`, `{a..b}`) is not a placeholder and stays literal; there is no
 * escape mechanism. Global flag: use with `matchAll` / `replace` only.
 */
export const STARTER_PLACEHOLDER = /\{([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)\}/g;

/** The validated project-type registry. Immutable after construction. */
export class ProjectTypeRegistry {
  private readonly entries: readonly ProjectTypeEntry[];
  private readonly bySlug: ReadonlyMap<string, ProjectTypeEntry>;
  private readonly vocabulary: CapabilityRegistry | undefined;

  constructor(entries: readonly ProjectTypeEntry[], vocabulary?: CapabilityRegistry) {
    this.entries = Object.freeze([...entries].sort((a, b) => a.position - b.position));
    this.bySlug = new Map(entries.map((e) => [e.slug, e]));
    this.vocabulary = vocabulary;
  }

  /**
   * 2.2.8 (M57 `rdztxzb8`): the Capability Model of a type entry — its
   * subjects and switches plus every subject in every type.
   */
  modelOf(entry: ProjectTypeEntry): ProjectCapabilities {
    return (this.vocabulary ?? hostCapabilityRegistry()).modelOf(typeItemsOf(entry));
  }

  /** 2.2.8: the reading of a type entry — model, subjects, switches and modes towards others. */
  readingOf(entry: ProjectTypeEntry): ProjectTypeReading {
    return {
      capabilities: this.modelOf(entry),
      subjects: entry.capabilities.subjects,
      switches: entry.capabilities.switches,
      others: entry.capabilities.others,
    };
  }

  has(slug: string): boolean {
    return this.bySlug.has(slug);
  }

  get(slug: string): ProjectTypeEntry | undefined {
    return this.bySlug.get(slug);
  }

  /**
   * 2.2.26 (M57 `y7od19e7`): the plugin activation filter of a type — its keys
   * and predicate — for the project plugin host (M13). `null` for `— brak` and
   * for a slug the registry does not know. M57 never calls the predicate.
   */
  pluginActivationFilter(slug: string): PluginActivationFilter | null {
    const entry = this.bySlug.get(slug);
    return entry ? pluginActivationFilterOf(entry) : null;
  }

  /** Every entry, in registry order (ascending by position). */
  list(): ProjectTypeEntry[] {
    return [...this.entries];
  }

  /**
   * 2.1.93 (M57 `y7od19e7`, M64 `on3mlgx3`): the capability set of the type a
   * project record's copy names (absent copy = `spec`), read from the registry
   * alone — no context is built, no `config.json` is read, nothing is
   * activated. `null` for a slug the current version does not know.
   */
  capabilitiesOfCopy(copyType: string | null | undefined): ProjectCapabilities | null {
    return this.typeOfCopy(copyType)?.capabilities ?? null;
  }

  /**
   * 2.2.8 (M57 `y7od19e7`): the reading of the type a project record's copy
   * names (absent copy = `spec`) — subjects, switches and the modes towards
   * others, also for a project that is not active — from the registry alone,
   * without opening the project. `null` for a slug the version does not know.
   */
  typeOfCopy(copyType: string | null | undefined): ProjectTypeReading | null {
    const entry = this.bySlug.get(copyType ?? DEFAULT_PROJECT_TYPE);
    return entry ? this.readingOf(entry) : null;
  }

  /**
   * The type list (slug, name, user description, icon, rail label) in registry
   * order — for the type cards, the type-grouped project lists and the type
   * rail. The position stays inside: the array order is its only carrier.
   */
  cards(): ProjectTypeCard[] {
    return this.entries.map((e) => ({
      slug: e.slug,
      name: e.name,
      description: e.description,
      icon: e.icon,
      railLabel: e.railLabel,
    }));
  }
}

function validateEntry(
  entry: ProjectTypeEntry,
  deps: Required<ProjectTypeRegistryDeps>,
): void {
  const fail: (message: string) => never = (message) => {
    throw new ProjectTypeRegistryError(entry.slug, message);
  };
  if (!KEBAB.test(entry.slug)) fail('project-type slug is not kebab-case');
  if (!Number.isInteger(entry.position) || entry.position <= 0) {
    fail('project-type position is not a positive integer');
  }
  // 2.1.150 (M57 `91ci7cqx`): the icon name itself is never checked against lucide.
  if (!entry.icon) fail('project-type icon is empty');
  if (!entry.railLabel) fail('project-type rail label is empty');
  if (entry.railLabel.length > 10) fail('project-type rail label is longer than 10 characters');

  // Subjects and switches: declared, each in its own field, never a subject in
  // every type, closed under requirements (L19, 2.2.8).
  const caps = entry.capabilities;
  for (const s of caps.subjects) {
    if (!deps.capabilities.isSubject(s)) {
      fail(
        deps.capabilities.isSwitch(s)
          ? `capabilities.subjects names "${s}", which is a switch, not a subject`
          : `capabilities.subjects names "${s}", which is not a declared subject`,
      );
    }
  }
  for (const w of caps.switches) {
    if (!deps.capabilities.isSwitch(w)) {
      fail(
        deps.capabilities.isSubject(w)
          ? `capabilities.switches names "${w}", which is a subject, not a switch`
          : `capabilities.switches names "${w}", which is not a declared switch`,
      );
    }
  }
  const items = typeItemsOf(entry);
  if (new Set(items).size !== items.length) fail('the type names a subject or a switch twice');
  deps.capabilities.assertTypeCapabilities(entry.slug, items);
  const typeSet = deps.capabilities.modelOf(items);

  // Modes towards others (L20 `Możliwości`, M57 `91ci7cqx`, M77 `9ck78djl`).
  for (const [cell, mode] of Object.entries(caps.others)) {
    const parts = cell.split(':');
    if (parts.length !== 2) fail(`capabilities.others cell "${cell}" is not of the form subject:action`);
    const [subjectId, action] = parts as [string, string];
    if (subjectId !== '*') {
      const s = deps.capabilities.subjects.get(subjectId);
      if (!s) fail(`capabilities.others cell "${cell}" names "${subjectId}", which is not a declared subject`);
      else if (s.scope === 'host') fail(`capabilities.others cell "${cell}" names a subject of scope host`);
    }
    if (action !== '*' && !(CELL_ACTIONS as readonly string[]).includes(action)) {
      fail(`capabilities.others cell "${cell}" has the action "${action}" — read, write, dispatch or *`);
    }
    if (!(CELL_MODES as readonly string[]).includes(mode)) {
      fail(`capabilities.others cell "${cell}" has the mode "${String(mode)}" — open, pick or none`);
    }
    // An explicit `write` cell (`subject:write`, `*:write`) has at most `pick`.
    if (action === 'write' && mode === 'open') {
      fail(`capabilities.others cell "${cell}" covers write, which has at most pick`);
    }
  }
  // 2.2.36 (M57 `91ci7cqx`, M77 `9ck78djl`): every `write` cell has at most
  // `pick` in its EFFECTIVE mode — a wildcard `open` (`subject:*`, `*:*`) is
  // valid only when a more specific `pick` / `none` entry covers each `write`
  // cell it reaches. A type wildcard never covers a subject of scope `host`,
  // so those subjects are skipped.
  for (const decl of deps.capabilities.subjects.list()) {
    if (decl.scope === 'host') continue;
    if (cellModeOf(caps.others, decl.id, 'write') !== 'open') continue;
    const covering = [`${decl.id}:*`, '*:write', '*:*'].find((k) => caps.others[k] !== undefined) ?? `${decl.id}:write`;
    fail(
      `capabilities.others cell "${covering}" makes "${decl.id}:write" effectively open — a write cell has at most pick; add a more specific pick or none entry`,
    );
  }

  const typeKeys = new Set(entry.onboarding?.typeKeys ?? []);
  for (const key of typeKeys) {
    const field = deps.fields.get(key);
    if (!field) fail(`onboarding key "${key}" is not declared in the project settings layer`);
    // 2.2.26 (L19 `5r0h4h6i`): the type's set meets the field's requirement — some group in full.
    if (!satisfies(typeSet, field!.requires)) {
      fail(unmetRequirementMessage(`onboarding key "${key}" requires`, field!.requires, typeSet));
    }
  }

  // 2.2.26 (M57 `91ci7cqx`): every key of the plugin activation filter is
  // declared in the project settings layer, its requirement is met by the
  // type's set and `context-rebuild` is among its effect classes — the active
  // plugin set is computed when the project context is built. `— brak` has no keys.
  const filter = pluginActivationFilterOf(entry);
  if (filter) {
    if (typeof filter.predicate !== 'function') fail('plugin activation filter has no predicate');
    for (const key of filter.keys) {
      const field = deps.fields.get(key);
      if (!field) fail(`plugin activation filter key "${key}" is not declared in the project settings layer`);
      if (!satisfies(typeSet, field!.requires)) {
        fail(unmetRequirementMessage(`plugin activation filter key "${key}" requires`, field!.requires, typeSet));
      }
      if (!hasEffect(field!, 'context-rebuild')) {
        fail(`plugin activation filter key "${key}" does not have the effect class context-rebuild`);
      }
    }
  }

  const common = new Map(deps.commonSteps.map((s) => [s.name, s]));
  // 2.1.89 (M16 `wkpeiwtx`): the wizard leaves out a common step whose
  // `requires` the type's set lacks, and a type step placed at it or replacing
  // it would silently go with it — refused here, against the type's set.
  const missingRequirement = (name: string): string | undefined => {
    const requires = common.get(name)?.requires;
    if (satisfies(typeSet, requires)) return undefined;
    const groups = normalizeRequirement(requires);
    return groups.length === 1 ? groups[0]!.find((c) => !typeSet.has(c)) : formatRequirement(groups);
  };
  for (const step of entry.onboarding?.steps ?? []) {
    if (!common.has(step.position.commonStep)) {
      fail(`step "${step.title}" is placed relative to unknown common step "${step.position.commonStep}"`);
    }
    const anchorLacks = missingRequirement(step.position.commonStep);
    if (anchorLacks) {
      fail(
        `step "${step.title}" is placed relative to common step "${step.position.commonStep}", which requires "${anchorLacks}" that the type's set does not contain`,
      );
    }
    if (step.replaces !== null) {
      const replacedLacks = missingRequirement(step.replaces);
      if (replacedLacks) {
        fail(
          `step "${step.title}" replaces common step "${step.replaces}", which requires "${replacedLacks}" that the type's set does not contain`,
        );
      }
    }
    for (const key of step.writes) {
      if (!typeKeys.has(key)) fail(`step "${step.title}" writes "${key}", which is not a type key`);
    }
    if (step.replaces !== null) {
      const replaced = common.get(step.replaces);
      if (!replaced) fail(`step "${step.title}" replaces unknown common step "${step.replaces}"`);
      for (const key of replaced!.writes) {
        if (!step.writes.includes(key)) {
          fail(`step "${step.title}" replaces "${step.replaces}" but does not write its key "${key}"`);
        }
      }
    }
  }

  // 2.1.89 (M57 `91ci7cqx`, `m57-requires-m02`): starter content `— brak` is
  // allowed; a set without `pages` requires `— brak` (no base root to write the
  // page into), a set with `pages` requires a template.
  const hasPages = typeSet.has(PAGES_SUBJECT);
  if (!hasPages && entry.starterContent) {
    fail('starter content requires subject "pages", which the type\'s set does not contain — a type without it must have none');
  }
  if (hasPages && !entry.starterContent) {
    fail('a type with subject "pages" must have starter content (a template)');
  }

  // The placeholders are checked only for a template.
  if (entry.starterContent) {
    const commonKeys = new Set(deps.commonSteps.flatMap((s) => s.writes));
    for (const m of entry.starterContent.template.matchAll(STARTER_PLACEHOLDER)) {
      const key = m[1]!;
      if (!commonKeys.has(key) && !typeKeys.has(key)) {
        fail(`starter-content placeholder "{${key}}" names neither a common onboarding key nor a type key`);
      }
    }
  }
}

/**
 * Builds and validates the project-type registry. Throws
 * {@link ProjectTypeRegistryError} (code `PROJECT_TYPE_REGISTRY_INVALID`) naming
 * the faulty entry's slug.
 */
export function buildProjectTypeRegistry(
  entries: readonly ProjectTypeEntry[],
  deps: ProjectTypeRegistryDeps,
): ProjectTypeRegistry {
  const full: Required<ProjectTypeRegistryDeps> = { commonSteps: COMMON_ONBOARDING_STEPS, ...deps };
  const seen = new Set<string>();
  const positions = new Map<number, string>();
  for (const entry of entries) {
    if (seen.has(entry.slug)) {
      throw new ProjectTypeRegistryError(entry.slug, 'two project-type entries carry this slug');
    }
    seen.add(entry.slug);
    validateEntry(entry, full);
    const other = positions.get(entry.position);
    if (other !== undefined) {
      throw new ProjectTypeRegistryError(entry.slug, `position ${entry.position} is already carried by "${other}"`);
    }
    positions.set(entry.position, entry.slug);
  }
  return new ProjectTypeRegistry(entries, full.capabilities);
}

/**
 * The host's project-type registry — built once per process, after the
 * subject and switch registries. A faulty entry throws and the server does not start.
 */
let hostRegistry: ProjectTypeRegistry | null = null;
export function hostProjectTypeRegistry(): ProjectTypeRegistry {
  if (!hostRegistry) {
    // 2.2.8 (M77 `5vfx9tqw`, M57 `wd9engvy`): subject registry → switch
    // registry → type registry, each validated before the next is built —
    // hostCapabilityRegistry builds the subject registry before the switch
    // registry, and the type registry is built over its result.
    const capabilities = hostCapabilityRegistry();
    const fields = buildFieldRegistry();
    // 2.2.8 (M57 `rgkqgr2b`, brief §1.5): the requirements of the modules and
    // of the settings fields name only subjects and switches — never a cell,
    // an access entry or a subject in every type. 2.2.26 (L19 `5r0h4h6i`):
    // each parses in the requirement grammar, or the start stops with
    // PROJECT_TYPE_REGISTRY_INVALID naming the declaration.
    assertRequirementDeclarations(capabilities, { fields: fields.list() });
    hostRegistry = buildProjectTypeRegistry(HOST_PROJECT_TYPE_ENTRIES, {
      capabilities,
      fields,
    });
  }
  return hostRegistry;
}
