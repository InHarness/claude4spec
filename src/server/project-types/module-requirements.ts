/**
 * 2.1.89 — the `Moduł wymaga` lists of the modules (L19 `5r0h4h6i`): a module
 * exists in a project only when the project has every capability it names, and
 * every layer section of the module inherits that requirement. Each requiring
 * module has a dependency record to the capability's owner (`m<NN>-requires-m02`
 * for `pages`, M02 `6h6zkenb`).
 *
 * The project context factory (M31 `m31ctx001`, M57 `rdztxzb8`) reads the
 * project's capability set once, at build, through {@link moduleMounted}: a
 * module whose requirement is not met has no route, no MCP server and no
 * service in the context — it is not merely hidden (M57 `4cvc2ecm`).
 */
import { BRIEFS_CAPABILITY, PAGES_CAPABILITY, PLANS_CAPABILITY } from './capabilities.js';
import { satisfies } from '../../shared/project-types.js';
import { CODE_ROOT_CAPABILITY_NAME, CODE_WRITE_CAPABILITY_NAME, WORKFLOW_CAPABILITY_NAME } from '../../shared/root-kinds.js';

const PAGES = PAGES_CAPABILITY.name;
const BRIEFS = BRIEFS_CAPABILITY.name;
const PLANS = PLANS_CAPABILITY.name;

/**
 * 2.1.121 — the modules whose `Moduł wymaga` names ALTERNATIVES: the module exists
 * in a project that has ANY of them. M06 (`5w73z01e`): `pages` albo `briefs` —
 * both the content of pages and the content of a brief, which a brief write
 * addresses by section, are split into sections. 2.1.176 (`m06-requires-m10`):
 * `plans` is the third reason — a plan's content is split into sections and its
 * write has the anchor guard. A module listed here is not in
 * {@link MODULE_REQUIREMENTS}.
 */
export const MODULE_REQUIREMENT_ALTERNATIVES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  M06: [PAGES, BRIEFS, PLANS], // Anchors & Section Index — `5w73z01e`
});

/** Module → its `Moduł wymaga` list. A module absent here exists in every type. */
export const MODULE_REQUIREMENTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  M08: [PAGES], // TODOs — `gtd0pqa1`
  // 2.1.176 (M10 `xb00jvp3`): Plans requires its own capability `plans`, not `pages`.
  M10: [PLANS], // Plans — `xb00jvp3`
  M12: [PAGES], // External MCP — `umup8tps`
  M14: [PAGES], // Page Links — `89kxcfga`
  M15: [PAGES], // Writing Styles — `ponc12lm`
  M19: [PAGES], // References & Consistency — `l5ti1ui1`
  // 2.1.121 (M23 `iifnvhtu`): Patches requires `pages` (no longer `briefs`) — a
  // patch proposes a change of the specification, applied to its pages and entities.
  M23: [PAGES],
  // 2.1.99 (M22 `me0mgrms` removed): External Skills requires no capability —
  // it exists in every type; its set follows the SOURCE project (`8tvwx2ry`).
  // 2.1.121 (M36 `z89ez33c`): Chat Artifacts requires nothing — each entry of its
  // registry is gated by its own capability (`artifactKindsFor`, `ff7ootuy`).
  // 2.1.121 (M46 `tu1lzvra` removed): Transagent requires nothing — it exists in
  // every type; each branch of the dispatcher and each list of its server is gated
  // by its own capability (`qq84x14h`).
  M56: [PAGES], // Shadows — `ss25x10l`
  // 2.1.129 (M63 `cgkfbaha`): Plan Execution Template requires nothing — all it
  // brings is a template, and the template catalog is process-wide.
  // 2.1.93 (M64 `mj4u0rz8`): Code Spec Projects exists only in a project with
  // `code-root` (owner M62, `m64-requires-m62`).
  M64: [CODE_ROOT_CAPABILITY_NAME],
  // 2.1.103 (M65 `kku0ujzx`): Brief Implementation exists only in a project with
  // `code-write` (its own capability, which depends on `code-root`).
  M65: [CODE_WRITE_CAPABILITY_NAME],
  // 2.1.129 (M70 `ihwrqlz4`): Workflow Description exists only in a project with
  // `workflow` (its own capability).
  M70: [WORKFLOW_CAPABILITY_NAME],
});

/** `true` when the project's capability set meets the module's `Moduł wymaga` list. */
export function moduleMounted(capabilities: ReadonlySet<string>, module: string): boolean {
  const anyOf = MODULE_REQUIREMENT_ALTERNATIVES[module];
  if (anyOf) return anyOf.some((c) => capabilities.has(c));
  return satisfies(capabilities, MODULE_REQUIREMENTS[module]);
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
 * the capability set does not mount: M06's anchor injection and section index,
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
