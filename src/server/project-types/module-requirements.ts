/**
 * 2.1.89 — the `Moduł wymaga` lists of the modules (L19 `5r0h4h6i`): a module
 * exists in a project only when the project's Capability Model has every
 * subject and switch it names, and every layer section of the module inherits
 * that requirement. Each requiring module has a dependency record to the
 * owner of the subject or switch (`m<NN>-requires-m02` for `pages`, M02
 * `6h6zkenb`).
 *
 * 2.2.8 (brief §1.5, M57 `rgkqgr2b`): a requirement names ONLY subjects and
 * switches — never a cell (`subject:action`), an access entry or a subject in
 * every type. {@link assertRequirementDeclarations} checks it at process start
 * for the modules, the settings fields and the context-type values; a
 * violation is `PROJECT_TYPE_REGISTRY_INVALID`.
 *
 * 2.2.26 (L19 `5r0h4h6i`): every requirement is written in the requirement
 * grammar — `+` joins items into a group, `|` joins groups — and a
 * requirement that does not parse is `PROJECT_TYPE_REGISTRY_INVALID` too. The
 * former alternative list of M06 is an ordinary requirement
 * `pages | briefs | plans`.
 *
 * The project context factory (M31 `m31ctx001`, M57 `rdztxzb8`) reads the
 * project's Capability Model once, at build, through {@link moduleMounted}: it
 * builds only the modules whose requirements the type meets — a module whose
 * requirement is not met has no route, no MCP server and no service in the
 * context; it is not merely hidden (M57 `4cvc2ecm`).
 */
import {
  requirementAnd,
  satisfies,
  type Requirement,
  type RequirementSpec,
} from '../../shared/project-types.js';
import {
  BRIEFS_SUBJECT,
  BRIEF_IMPLEMENTATION_REQUIRES,
  COMMANDS_SUBJECT,
  PAGES_SUBJECT,
  PLANS_SUBJECT,
  SOURCES_SUBJECT,
  WORKFLOW_SUBJECT,
} from '../../shared/subjects.js';
import type { CapabilityRegistry } from './capabilities.js';

const PAGES = PAGES_SUBJECT;
const BRIEFS = BRIEFS_SUBJECT;
const PLANS = PLANS_SUBJECT;

/**
 * Module → its `Moduł wymaga` requirement (subjects and switches only), in the
 * requirement grammar: the text form (`pages | briefs | plans`) or the array
 * form, which is one group (every item needed). A module absent here exists
 * in every type — 2.2.8 (brief §1.5): M36, M46, M55, M63 and M77 require
 * nothing; 2.2.26 (M22 `1mr6c6fq`): M22 requires `pages | sources`.
 */
export const MODULE_REQUIREMENTS = Object.freeze({
  // 2.1.121 (M06 `5w73z01e`): `pages` albo `briefs` — both the content of pages
  // and the content of a brief, which a brief write addresses by section, are
  // split into sections. 2.1.176 (`m06-requires-m10`): `plans` is the third
  // reason. 2.2.26 (L19 `5r0h4h6i`): an ordinary grammar requirement.
  M06: `${PAGES} | ${BRIEFS} | ${PLANS}`, // Anchors & Section Index — `5w73z01e`
  M08: [PAGES], // TODOs — `gtd0pqa1`
  // 2.1.176 (M10 `xb00jvp3`): Plans requires its own subject `plans`, not `pages`.
  M10: [PLANS], // Plans — `xb00jvp3`
  M12: [PAGES], // External MCP — `umup8tps`
  M14: [PAGES], // Page Links — `89kxcfga`
  M15: [PAGES], // Writing Styles — `ponc12lm`
  M19: [PAGES], // References & Consistency — `l5ti1ui1`
  // 2.1.121 (M23 `iifnvhtu`): Patches requires `pages` (no longer `briefs`) — a
  // patch proposes a change of the specification, applied to its pages and entities.
  M23: [PAGES],
  // 2.2.26 (M22 `1mr6c6fq`): External Skills exists only in a project whose
  // type has `pages` or `sources` (Codebase without `pages` included); its set
  // follows the SOURCE project (`8tvwx2ry`).
  M22: `${PAGES} | ${SOURCES_SUBJECT}`,
  // 2.1.121 (M36 `z89ez33c`): Chat Artifacts requires nothing — its kinds are the
  // project's subjects with `artifact: yes` (`artifactKindsInProject`, `ff7ootuy`).
  // 2.1.121 (M46 `tu1lzvra` removed): Transagent requires nothing — it exists in
  // every type; each branch of the dispatcher and each list of its server is gated
  // by its own subject (`qq84x14h`).
  // 2.2.8 (brief §1.5): M55 (Remote Runs) and M77 (Access Model) require nothing.
  M56: [PAGES], // Shadows — `ss25x10l`
  // 2.1.129 (M63 `cgkfbaha`): Plan Execution Template requires nothing — all it
  // brings is a template, and the template catalog is process-wide.
  // 2.1.93 (M64 `mj4u0rz8`): Code Spec Projects exists only in a project with
  // the subject `sources` (owner M62, `m64-requires-m62`).
  M64: [SOURCES_SUBJECT],
  // 2.2.8 (brief §1.1, §1.5): Brief Implementation exists only in a project with
  // the subjects `sources` + `commands` + `briefs` (the capability `code-write` is gone).
  M65: BRIEF_IMPLEMENTATION_REQUIRES,
  // 2.2.8 (brief §1.5): Project Commands exists only in a project with the
  // subject `commands` (the former capability `run-commands`) — its `commands`
  // key, its `#commands` card and the command executor go with it.
  M68: [COMMANDS_SUBJECT],
  // 2.1.129 (M70 `ihwrqlz4`): Workflow Description exists only in a project with
  // the subject `workflow`.
  M70: [WORKFLOW_SUBJECT],
  // 2.2.8 (brief §1.5): the codebase chat (M74, the `codebase_chat` value)
  // exists only in a project with the subjects `sources` + `briefs`.
  M74: [SOURCES_SUBJECT, BRIEFS_SUBJECT],
} satisfies Record<string, RequirementSpec>);

/** The module table read by an arbitrary module id. */
const MODULE_REQUIREMENT_TABLE: Readonly<Record<string, RequirementSpec>> = MODULE_REQUIREMENTS;

/** The module's `Moduł wymaga` as groups; `[]` for a module that exists in every type. */
export function moduleRequirement(module: string): Requirement {
  return requirementAnd(MODULE_REQUIREMENT_TABLE[module]);
}

/** `true` when the project's Capability Model meets the module's `Moduł wymaga` requirement. */
export function moduleMounted(capabilities: ReadonlySet<string>, module: string): boolean {
  return satisfies(capabilities, MODULE_REQUIREMENT_TABLE[module]);
}

/** What {@link assertRequirementDeclarations} checks besides the module requirements. */
export interface RequirementDeclarations {
  /** The modules' `Moduł wymaga` requirements; default: {@link MODULE_REQUIREMENTS}. */
  modules?: Readonly<Record<string, RequirementSpec>>;
  /** Settings fields — their `requires` (the L17 `Wymaga` column). */
  fields?: ReadonlyArray<{ key: string; requires?: RequirementSpec }>;
  /** Context-type values — the module's and the row's own requirements. */
  contextTypeRows?: ReadonlyArray<{
    value: string;
    moduleRequires: RequirementSpec;
    requires: RequirementSpec;
  }>;
}

/**
 * 2.2.8 (M57 `rgkqgr2b`, brief §1.5): the start check of every requirement —
 * the modules' `Moduł wymaga`, the settings fields' `Wymaga` and the
 * context-type values' requirements parse in the requirement grammar (2.2.26)
 * and name only declared subjects and switches. A cell (`pages:read`), an access entry or a
 * subject in every type as an item of a requirement throws
 * `ProjectTypeRegistryError` (`PROJECT_TYPE_REGISTRY_INVALID`) naming the
 * faulty declaration; the server does not start.
 */
export function assertRequirementDeclarations(
  vocabulary: CapabilityRegistry,
  declarations: RequirementDeclarations = {},
): void {
  for (const [module, requires] of Object.entries(declarations.modules ?? MODULE_REQUIREMENT_TABLE)) {
    vocabulary.assertRequirement(module, requires);
  }
  for (const field of declarations.fields ?? []) {
    vocabulary.assertRequirement(`settings field ${field.key}`, field.requires);
  }
  for (const row of declarations.contextTypeRows ?? []) {
    const declaration = `context type ${row.value}`;
    // Each part parses on its own; the value's requirement is their conjunction.
    vocabulary.assertRequirement(declaration, row.moduleRequires);
    vocabulary.assertRequirement(declaration, row.requires);
  }
}

/**
 * The module that owns a file-change reaction (L7), read from its id's
 * `m<NN>-` prefix (`m06-section-indexer` → `M06`). `null` for an id without one.
 */
export function reactionModule(reactionId: string): string | null {
  const m = /^m(\d{2})-/.exec(reactionId);
  return m ? `M${m[1]}` : null;
}

/**
 * 2.1.89 (L19 `Moduł wymaga`, L7) — a binder that drops the reactions of a module
 * the Capability Model does not mount: M06's anchor injection and section index,
 * M08's TODO index, M14's link index and rename sync are not bound on any root
 * of a project without `pages`. Every other reaction goes to `binder` unchanged.
 */
export function moduleGatedBinder<B extends { bindReaction(id: string, ...rest: never[]): void }>(
  binder: B,
  capabilities: ReadonlySet<string>,
): Pick<B, 'bindReaction'> {
  return {
    bindReaction: ((id: string, ...rest: never[]) => {
      const module = reactionModule(id);
      if (module && !moduleMounted(capabilities, module)) return;
      binder.bindReaction(id, ...rest);
    }) as B['bindReaction'],
  };
}
