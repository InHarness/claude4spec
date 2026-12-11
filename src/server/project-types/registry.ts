/**
 * 2.1.77 — M57 `Project Type (L20)`, the layer's runtime (how-mode).
 *
 * The project-type registry is the SUM of the type modules' entries, registered
 * statically in host code (M57 `5j5aunoy`). 2.1.86: its order is ascending by
 * each entry's `position`, never the registration order. It is built at process start, AFTER the capability registry, and every entry
 * is validated there (M57 `91ci7cqx`):
 *
 *  - the slug is unique and kebab-case;
 *  - 2.1.86: the position is a positive integer, unique in the registry;
 *  - 2.1.150: the icon is non-empty (its name is not checked against
 *    `lucide-react`); the rail label is non-empty and at most 10 characters;
 *  - every capability of the set is declared in the capability registry (and the
 *    set is closed under dependencies — L19 `rgkqgr2b`);
 *  - every type key is declared in the project settings layer, and the
 *    capabilities it requires fit in the type's set;
 *  - every type step writes type keys only, and a step replacing a common step
 *    writes every key of the replaced step;
 *  - 2.1.89: starter content `— brak` (`null`) is allowed; a set without
 *    `pages` requires `— brak`, a set with `pages` requires a template;
 *  - the starter-content template's placeholders name common onboarding keys or
 *    type keys (checked only for a template).
 *
 * A violation stops the server start with `PROJECT_TYPE_REGISTRY_INVALID`. There
 * is no runtime check (the final onboarding write is common and does not know
 * which step fed it).
 *
 * The entry is handed out (M57 `y7od19e7`) as: the type list (slug, name, user
 * description, 2.1.150: icon and rail label) for the create-project page, the
 * type-grouped project lists and the type rail; the capability set for activation
 * and (2.1.93) for the code project's list of specification projects (M64),
 * which reads it for the type from the copy in the project record, without
 * opening the project ({@link ProjectTypeRegistry.capabilitiesOfCopy}); the
 * starter content (possibly `— brak`) for activation; onboarding steps and type
 * keys for the wizard; the prompt description for the `<project_type>` prompt
 * block.
 */
import type { FieldRegistry } from '../settings/field-registry.js';
import { buildFieldRegistry } from '../settings/registry.js';
import type { ProjectTypeCard } from '../../shared/project-types.js';
import {
  PAGES_CAPABILITY,
  ProjectTypeRegistryError,
  hostCapabilityRegistry,
  projectCapabilitySet,
  type CapabilityRegistry,
  type ProjectCapabilities,
} from './capabilities.js';
import { DEFAULT_PROJECT_TYPE } from '../config.js';
import { HOST_PROJECT_TYPE_ENTRIES } from './entries.js';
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

/** L20 `Zawartość startowa`. */
export interface ProjectTypeStarterContent {
  /** The starter page, relative to the base root. */
  path: string;
  /** The template, verbatim; `{key}` placeholders name onboarding keys. */
  template: string;
  /** Keys the activation sets to a value pointing at this page. */
  entryKeys: readonly string[];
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
  /** The text the `<project_type>` prompt block gives the agent verbatim. */
  promptDescription: string;
  /** Capability names; an empty list is valid. */
  capabilities: readonly string[];
  onboarding: ProjectTypeOnboarding | null;
  starterContent: ProjectTypeStarterContent | null;
}

export interface ProjectTypeRegistryDeps {
  capabilities: CapabilityRegistry;
  /** The project settings layer — the declared config keys and their `requires`. */
  fields: FieldRegistry;
  commonSteps?: readonly CommonOnboardingStep[];
}

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PLACEHOLDER = /\{([A-Za-z][\w.-]*)\}/g;

/** The validated project-type registry. Immutable after construction. */
export class ProjectTypeRegistry {
  private readonly entries: readonly ProjectTypeEntry[];
  private readonly bySlug: ReadonlyMap<string, ProjectTypeEntry>;

  constructor(entries: readonly ProjectTypeEntry[]) {
    this.entries = Object.freeze([...entries].sort((a, b) => a.position - b.position));
    this.bySlug = new Map(entries.map((e) => [e.slug, e]));
  }

  has(slug: string): boolean {
    return this.bySlug.has(slug);
  }

  get(slug: string): ProjectTypeEntry | undefined {
    return this.bySlug.get(slug);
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
    const entry = this.bySlug.get(copyType ?? DEFAULT_PROJECT_TYPE);
    return entry ? projectCapabilitySet(entry.capabilities) : null;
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
  const fail = (message: string): never => {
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

  // Capabilities: declared and closed under dependencies (L19).
  deps.capabilities.assertTypeCapabilities(entry.slug, entry.capabilities);
  const typeSet = new Set(entry.capabilities);

  const typeKeys = new Set(entry.onboarding?.typeKeys ?? []);
  for (const key of typeKeys) {
    const field = deps.fields.get(key);
    if (!field) fail(`onboarding key "${key}" is not declared in the project settings layer`);
    for (const c of field!.requires ?? []) {
      if (!typeSet.has(c)) {
        fail(`onboarding key "${key}" requires capability "${c}", which the type's set does not contain`);
      }
    }
  }

  const common = new Map(deps.commonSteps.map((s) => [s.name, s]));
  // 2.1.89 (M16 `wkpeiwtx`): the wizard leaves out a common step whose
  // `requires` the type's set lacks, and a type step placed at it or replacing
  // it would silently go with it — refused here, against the type's set.
  const missingRequirement = (name: string): string | undefined =>
    (common.get(name)?.requires ?? []).find((c) => !typeSet.has(c));
  for (const step of entry.onboarding?.steps ?? []) {
    if (!common.has(step.position.commonStep)) {
      fail(`step "${step.title}" is placed relative to unknown common step "${step.position.commonStep}"`);
    }
    const anchorLacks = missingRequirement(step.position.commonStep);
    if (anchorLacks) {
      fail(
        `step "${step.title}" is placed relative to common step "${step.position.commonStep}", which requires capability "${anchorLacks}" that the type's set does not contain`,
      );
    }
    if (step.replaces !== null) {
      const replacedLacks = missingRequirement(step.replaces);
      if (replacedLacks) {
        fail(
          `step "${step.title}" replaces common step "${step.replaces}", which requires capability "${replacedLacks}" that the type's set does not contain`,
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
  const hasPages = typeSet.has(PAGES_CAPABILITY.name);
  if (!hasPages && entry.starterContent) {
    fail('starter content requires capability "pages", which the type\'s set does not contain — a type without it must have none');
  }
  if (hasPages && !entry.starterContent) {
    fail('a type with capability "pages" must have starter content (a template)');
  }

  // The placeholders are checked only for a template.
  if (entry.starterContent) {
    const commonKeys = new Set(deps.commonSteps.flatMap((s) => s.writes));
    for (const m of entry.starterContent.template.matchAll(PLACEHOLDER)) {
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
  return new ProjectTypeRegistry(entries);
}

/**
 * The host's project-type registry — built once per process, after the
 * capability registry. A faulty entry throws and the server does not start.
 */
let hostRegistry: ProjectTypeRegistry | null = null;
export function hostProjectTypeRegistry(): ProjectTypeRegistry {
  hostRegistry ??= buildProjectTypeRegistry(HOST_PROJECT_TYPE_ENTRIES, {
    capabilities: hostCapabilityRegistry(),
    fields: buildFieldRegistry(),
  });
  return hostRegistry;
}
