/**
 * M44 `317cwhlj` / `3f5ej79s` / `7q3ny9bb` — the turn argument contract: the whole
 * `mcpServers` argument `adapter.execute(...)` receives, assembled by the
 * context-type registry's turn handler from the thread's row.
 *
 * - **Turn servers** = the base set (`skill-tools`, `workspace-tools`) ∪ the
 *   positions of the row's `Serwery` column, each under the condition its owner
 *   holds ({@link SERVER_MOUNT_CONDITIONS}, e.g. "top-level thread only"). A
 *   server outside that sum the turn does not get.
 * - **The pool** for the `pula` position is what the plugin host registers
 *   (`buildMcpServers()`): `entity-tools`, the custom servers of active types and
 *   plugins, and the host's `reference-tools` / `release-tools`. Its assembly
 *   knows no value. A row takes it whole (`pula`) or names pool servers one by
 *   one. On a name collision a base-set or row-named server built by the handler
 *   wins: its pool factory is never built.
 * - **The profile gate** filters the tools by the row's `Klasy operacji` and
 *   drops a server left with no tools. In a peer turn (2.1.96) those classes are
 *   first narrowed to their intersection with {`read`, `plan`, `brief`}
 *   ({@link turnOperationClasses}), so a write tool is cut whatever the row says.
 *   In a workflow sub-thread (`workflow_step_pin`) the gate takes `transagent`
 *   and `runs` away, and only those: `peer` (`ask`) stays where the row has it
 *   (2.1.193). The servers of the pin (`workflow-tools`) are not gated: the pin
 *   mounts them outside the row's cells (2.2.10, M44 `7q3ny9bb`).
 *
 * Pure: one function, one result, shared by the `<tooling>` inventory and by
 * every `adapter.execute`, so the set the model is told about and the set it is
 * given cannot differ.
 */

import type { McpServerFactory } from '../../shared/plugin-host/mcp.js';
import { gateServer } from '../operations/profile-gate.js';
import { isPinMountedServer, PIN_MOUNTED_SERVERS } from './pin-mounted-servers.js';
import { RUN_TOOLS_SERVER, runToolsMountCondition } from '../mcp/run-tools.js';
import { TRANSAGENT_TOOLS_SERVER, transagentToolsMountCondition } from '../mcp/transagent-tools.js';
import { PLAN_TOOLS_SERVER, planToolsMountCondition } from '../mcp/plan-tools.js';
import { CODE_TOOLS_SERVER, codeToolsMountCondition } from '../mcp/code-tools.js';
import {
  WORKFLOW_DESCRIPTION_TOOLS_SERVER,
  workflowDescriptionToolsMountCondition,
} from '../mcp/workflow-description-tools.js';
import { IMPLEMENTATION_TOOLS_SERVER, implementationToolsMountCondition } from '../mcp/implementation-tools.js';
import { WORKFLOW_TOOLS_SERVER, workflowToolsMountCondition } from '../mcp/workflow-tools.js';
import { DISPATCH_TOOLS_SERVER, dispatchToolsMountCondition } from '../mcp/dispatch-tools.js';
import { turnOperationClasses } from './context-types/registry.js';
import { BASE_SERVER_SET, POOL, rowTakesPool, type ContextTypeRow } from './context-types/row.js';

export interface TurnServerEntry {
  name: string;
  server: McpServerFactory;
}

/** Selects pool factories by server name, before any of them is invoked. */
export type PoolSelector = (name: string) => boolean;

/** What a server owner's mount condition reads of the turn. */
export interface TurnMountContext {
  parentThreadId: string | null;
  /**
   * 2.1.193 (M46 `exchr4q9`): the thread's delegation marker
   * (`chat_thread.delegated_by`). A delegated thread never gets
   * `transagent-tools` — the depth guard. Absent = not delegated.
   */
  delegatedBy?: string | null;
  /** 2.1.89 (L19 `Moduł wymaga`): the project's capability set. Absent (rigs) = every module mounted. */
  capabilities?: ReadonlySet<string>;
  /**
   * 2.1.96 (M44 `3f5ej79s`, M05 `6vum1iqz`): a turn of a thread founded as a
   * consultation thread. The profile gate narrows the row's `Klasy operacji` to
   * their intersection with {`read`, `plan`}. Absent = not a peer turn.
   */
  peerTurn?: boolean;
  /**
   * M66 (`8icfbtzp`): the turn's thread has `workflow_step_pin` — a workflow
   * sub-thread. `workflow-tools` is mounted only then, and the profile gate
   * takes the classes `transagent` and `runs` away (M44 `3f5ej79s`). Absent = no pin.
   */
  workflowStep?: boolean;
}

/**
 * The mount conditions proper to one server, each held by the server's owner
 * (M46 for orchestration, M55 for Runs, M10 for plans, M62 for the code root —
 * 2.1.89 `hi30kf0r`: only with the `code-root` capability; M65 for
 * `implementation-tools` — 2.1.103: only with `code-write`; M70 for
 * `workflow-description-tools` — 2.1.129: only with `workflow`). The registry holds no gate of its own.
 */
export const SERVER_MOUNT_CONDITIONS: Readonly<Record<string, (turn: TurnMountContext) => boolean>> = {
  [TRANSAGENT_TOOLS_SERVER]: transagentToolsMountCondition,
  [RUN_TOOLS_SERVER]: runToolsMountCondition,
  [PLAN_TOOLS_SERVER]: planToolsMountCondition,
  [CODE_TOOLS_SERVER]: codeToolsMountCondition,
  // 2.1.129 (M70 `eaej3gkh`): only with `workflow`.
  [WORKFLOW_DESCRIPTION_TOOLS_SERVER]: workflowDescriptionToolsMountCondition,
  // 2.1.103 (M65 `pj3hrslu`): only with `code-write`.
  [IMPLEMENTATION_TOOLS_SERVER]: implementationToolsMountCondition,
  // M66 (`8icfbtzp`): only in a thread with `workflow_step_pin`.
  [WORKFLOW_TOOLS_SERVER]: workflowToolsMountCondition,
  // 2.1.193 (M66 `8icfbtzp`): top-level, undelegated, only with `workflow-dispatch`.
  [DISPATCH_TOOLS_SERVER]: dispatchToolsMountCondition,
};

/**
 * 2.1.176 (M66 `8icfbtzp`) — the servers a turn gets from its thread's pin, not
 * from the row: `workflow-tools` is part of the workflow sub-thread's base set,
 * mounted in every value of the registry, under its owner's only condition —
 * the thread has `workflow_step_pin`. A row naming it changes nothing.
 * 2.2.10 (M44 `7q3ny9bb`): mounted outside the row's cells — the profile gate
 * of {@link assembleTurnMcpServers} does not filter their tools. Declared in a
 * leaf module (`./pin-mounted-servers.ts`) for the prompt composition (M48).
 */
export { PIN_MOUNTED_SERVERS };

/**
 * The servers a turn of this row may mount, by name: the base set, the servers
 * of the pin ({@link PIN_MOUNTED_SERVERS}) and the row's named positions, each
 * passing its owner's condition. `pula` is not a name — it is resolved against
 * the pool by {@link poolSelector}.
 */
export function turnServerNames(row: ContextTypeRow, turn: TurnMountContext): Set<string> {
  const out = new Set<string>();
  for (const name of [...BASE_SERVER_SET, ...PIN_MOUNTED_SERVERS, ...row.servers]) {
    if (name === POOL) continue;
    const condition = SERVER_MOUNT_CONDITIONS[name];
    if (condition && !condition(turn)) continue;
    out.add(name);
  }
  return out;
}

/**
 * Which pool servers the row takes, as a predicate over the factory NAME: all of
 * them under `pula`, otherwise only those it names. `shadowed` are names a
 * handler entry owns; their pool factory is skipped.
 */
export function poolSelector(
  row: ContextTypeRow,
  named: ReadonlySet<string>,
  shadowed: ReadonlySet<string> = new Set(),
): PoolSelector {
  const whole = rowTakesPool(row);
  return (name) => !shadowed.has(name) && (whole || named.has(name));
}

/**
 * The assembly, in order. `buildPool` builds the host pool restricted to the
 * selector (`ProjectPluginHost.buildMcpServers({ include })`); `handlerServers`
 * are the handler's own builders by name — invoked only for a name the turn
 * mounts, and a builder returning `null` (e.g. `brief-tools` with no
 * `brief_path`) mounts nothing; `pluginServerNames` are the servers whose tools a
 * plugin, not this repo, decided (the gate fails them closed for read-only rows).
 */
export function assembleTurnMcpServers(args: {
  row: ContextTypeRow;
  turn: TurnMountContext;
  buildPool: (include: PoolSelector) => readonly TurnServerEntry[];
  handlerServers: Readonly<Record<string, () => McpServerFactory | null>>;
  pluginServerNames?: ReadonlySet<string>;
  /** 2.1.78 — the plugin servers of a project-local overlay: their declared classes are ignored (`write`). */
  overlayServerNames?: ReadonlySet<string>;
}): TurnServerEntry[] {
  const named = turnServerNames(args.row, args.turn);
  const handlerNames = new Set([...named].filter((n) => Object.prototype.hasOwnProperty.call(args.handlerServers, n)));
  const handlerEntries: TurnServerEntry[] = [];
  for (const name of handlerNames) {
    const server = args.handlerServers[name]!();
    if (server) handlerEntries.push({ name, server });
  }
  // A pool server whose owner condition fails is not mounted from the pool either.
  const blocked = new Set(
    Object.entries(SERVER_MOUNT_CONDITIONS)
      .filter(([, condition]) => !condition(args.turn))
      .map(([name]) => name),
  );
  const merged = [
    ...args.buildPool(poolSelector(args.row, named, new Set([...handlerNames, ...blocked]))),
    ...handlerEntries,
  ];
  /**
   * 2.2.10 (M44 `7q3ny9bb`, M66 `8icfbtzp`) — a server of the pin
   * ({@link PIN_MOUNTED_SERVERS}) is mounted outside the row's cells: its tools
   * pass whatever the row's classes, though each has an operation record
   * (`submit_result` is `write`). A value without a cell of the runs gets the
   * whole set in a workflow sub-thread; its mount condition (the pin) was
   * applied above. Every other server goes through the profile gate.
   */
  const classes = turnOperationClasses(args.row, args.turn);
  const out: TurnServerEntry[] = [];
  for (const { name, server } of merged) {
    if (isPinMountedServer(name)) {
      out.push({ name, server });
      continue;
    }
    const gated = gateServer(classes, name, server, args.pluginServerNames, args.overlayServerNames);
    if (gated) out.push({ name, server: gated });
  }
  return out;
}
