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
import { PAGES_CAPABILITY } from './capabilities.js';
import { satisfies } from '../../shared/project-types.js';
import { CODE_ROOT_CAPABILITY_NAME, CODE_WRITE_CAPABILITY_NAME } from '../../shared/root-kinds.js';

const PAGES = PAGES_CAPABILITY.name;

/** Module → its `Moduł wymaga` list. A module absent here exists in every type. */
export const MODULE_REQUIREMENTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  M06: [PAGES], // Anchors & Section Index — `5w73z01e`
  M08: [PAGES], // TODOs — `gtd0pqa1`
  M10: [PAGES], // Plans — `xb00jvp3`
  M12: [PAGES], // External MCP — `umup8tps`
  M14: [PAGES], // Page Links — `89kxcfga`
  M15: [PAGES], // Writing Styles — `ponc12lm`
  M19: [PAGES], // References & Consistency — `l5ti1ui1`
  // 2.1.99 (M22 `me0mgrms` removed): External Skills requires no capability —
  // it exists in every type; its set follows the SOURCE project (`8tvwx2ry`).
  M36: [PAGES], // Chat Artifacts — `fsexgvc0`
  M46: [PAGES], // Transagent — `tu1lzvra`
  M56: [PAGES], // Shadows — `ss25x10l`
  // 2.1.113 (M63 `gwwpggbk`): Plan Execution (the workflow `plan-execution`)
  // exists only in a project with pages (`m63-requires-m02`).
  M63: [PAGES],
  // 2.1.93 (M64 `mj4u0rz8`): Code Spec Projects exists only in a project with
  // `code-root` (owner M62, `m64-requires-m62`).
  M64: [CODE_ROOT_CAPABILITY_NAME],
  // 2.1.103 (M65 `kku0ujzx`): Brief Implementation exists only in a project with
  // `code-write` (its own capability, which depends on `code-root`).
  M65: [CODE_WRITE_CAPABILITY_NAME],
});

/** `true` when the project's capability set meets the module's `Moduł wymaga` list. */
export function moduleMounted(capabilities: ReadonlySet<string>, module: string): boolean {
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
