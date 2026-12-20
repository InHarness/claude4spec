/**
 * M44 `317cwhlj` / `3f5ej79s` / `7q3ny9bb` — the turn argument contract: the whole
 * `mcpServers` argument `adapter.execute(...)` receives, assembled by the
 * context-type registry's turn handler from the thread's row.
 *
 * 2.2.8 (brief §3.2) — the turn's tools, in five steps, over the tools of the
 * host servers and the pool servers:
 *  1. a tool whose cell passes presence (M77 `n9aokqj2`): the Capability Model
 *     (level 1), the row's `self` (own project) or `others` (a target parameter
 *     pointing elsewhere) with the base cells (level 4);
 *  2. minus the row's `except` (level 4);
 *  3. minus the turn modifiers — plan mode, consultation turn, workflow
 *     sub-thread, delegated thread (level 5, `access/turn-modifiers.ts`);
 *  4. plus the companion operations, which follow their dispatch through the
 *     row and the sub-thread / delegated modifiers, not through plan mode;
 *  5. plus the engine tools of the pin (`workflow-tools`), only in a thread with
 *     `workflow_step_pin`, in every value, outside the cells — their records
 *     do not gate them.
 * Steps 1–4 are one filter (`turnCellGate`, `operations/profile-gate.ts`). A host
 * tool without a catalog record, or whose record lacks `przedmiot` /
 * `dzialanie`, has no cell and is not let through. A turn takes a tool's
 * rendering only from the operation's `internalTools` (channel `internal`).
 *
 * - **The pool** is what the plugin host registers (`buildMcpServers()`):
 *   `entity-tools`, the custom servers of active types and plugins, and the
 *   host's `reference-tools` / `release-tools`. Its assembly knows no value.
 *   The handler's own servers — `code-tools` and `workflow-description-tools`
 *   among them, registered apart from the pool — are host servers too. On a
 *   name collision the host server built by the handler wins: its pool factory
 *   is never built.
 * - A row names no servers: a server is mounted when at least one of its
 *   tools is left after the filter. A tool outside the turn set is not
 *   registered, so a call of it answers `Tool not available in this context`.
 *
 * Pure: one function, one result, shared by the `<tooling>` inventory and by
 * every `adapter.execute`, so the set the model is told about and the set it is
 * given cannot differ.
 */

import type { McpServerFactory } from '../../shared/plugin-host/mcp.js';
import type { CellMode } from '../../shared/project-types.js';
import { gateServerByCells, turnCellGate, type TurnCellGate } from '../operations/profile-gate.js';
import { hostSubjectRegistry } from '../project-types/capabilities.js';
import { targetParamDeclared, turnCellsToward, type AccessSource } from '../access/evaluate.js';
import type { AccessConfig } from '../config.js';
import { projectReadTarget } from '../operations/addressing.js';
import { turnModifierFacts } from '../access/turn-modifiers.js';
import { isPinMountedServer, PIN_MOUNTED_SERVERS } from './pin-mounted-servers.js';
import type { ContextTypeRow } from './context-types/row.js';

export interface TurnServerEntry {
  name: string;
  server: McpServerFactory;
}

/** Selects pool factories by server name, before any of them is invoked. */
export type PoolSelector = (name: string) => boolean;

/**
 * What the turn's cell filter reads of the turn (brief §3.2): the facts of the
 * four turn modifiers, the project's Capability Model and its modes toward
 * others. 2.2.8 (M44 `317cwhlj`): `parentThreadId`, `delegatedBy` and the
 * effective plan mode reach the operation owners only for the conditions proper
 * to one operation — a companion and the plan-mode refusal of a dispatch.
 */
export interface TurnMountContext {
  parentThreadId: string | null;
  /**
   * 2.1.193 (M46 `exchr4q9`): the thread's delegation marker
   * (`chat_thread.delegated_by`) — the delegated-thread modifier subtracts the
   * dispatch cells (the depth guard). Absent = not delegated.
   */
  delegatedBy?: string | null;
  /** 2.1.89 (L19 `Moduł wymaga`): the project's capability set. Absent (rigs) = every module mounted. */
  capabilities?: ReadonlySet<string>;
  /**
   * 2.1.96 (M05 `6vum1iqz`): a turn of a thread founded as a consultation
   * thread — the consultation-turn modifier (M44 `sf7rtxwi`). Absent = not a
   * peer turn.
   */
  peerTurn?: boolean;
  /**
   * M66 (`8icfbtzp`): the turn's thread has `workflow_step_pin` — a workflow
   * sub-thread. `workflow-tools` is mounted only then, and the modifier of the
   * workflow sub-thread subtracts the run dispatch cells (M44 `sf7rtxwi`). Absent = no pin.
   */
  workflowStep?: boolean;
  /**
   * 2.2.18 (M72 `0n2vkgtm`, M44 `sf7rtxwi`): the step pin carries the node's
   * `enableTransagent: false` — the workflow sub-thread modifier subtracts
   * `threads:dispatch` too. Read only with `workflowStep`. Absent = the node
   * does not forbid turn dispatch.
   */
  workflowStepNoTransagent?: boolean;
  /**
   * 2.2.8 (M44 `sf7rtxwi`, M05 `snotvxlk`): the turn's effective plan mode
   * (pinned posture or thread flag) — the plan-mode modifier. Absent = off.
   */
  planMode?: boolean;
  /** 2.2.8: the project's id (a target equal to it is the project itself). Absent = rigs. */
  projectId?: string;
  /**
   * 2.2.8 (M77 `9ck78djl`): the project type's modes toward other projects
   * (level 1 toward others). Absent = none: no cell passes toward others.
   */
  others?: Readonly<Record<string, CellMode>>;
}

/**
 * The source project of the turn's presence evaluation: its Capability Model
 * with the subjects every type has (a set built without them — a rig — still
 * has them), or every host subject when the turn carries no model (rigs:
 * every module mounted). The relation is never read for presence.
 */
export function turnAccessSource(turn: TurnMountContext): AccessSource {
  const subjects = hostSubjectRegistry();
  const capabilities =
    turn.capabilities === undefined
      ? new Set<string>(subjects.ids())
      : new Set<string>([...turn.capabilities, ...subjects.inEveryType()]);
  return { id: turn.projectId ?? '', capabilities, others: turn.others ?? {} };
}

/** The turn's cell filter (brief §3.2 steps 1–4) for this row and turn. */
export function turnCellGateFor(row: Pick<ContextTypeRow, 'cells'>, turn: TurnMountContext): TurnCellGate {
  return turnCellGate({
    row,
    source: turnAccessSource(turn),
    facts: turnModifierFacts({
      effectivePlanMode: turn.planMode === true,
      entry: turn.peerTurn ? 'consultation' : null,
      workflowStepPin: turn.workflowStep ? { enableTransagent: turn.workflowStepNoTransagent === true ? false : undefined } : null,
      delegatedBy: turn.delegatedBy ?? null,
    }),
  });
}

/**
 * Is the catalog operation in a turn of this row? The handler asks it before
 * building something a tool needs (the transagent dispatcher for
 * `spawn_child_turn`), so the decision is the same one the assembly makes.
 */
export function turnOperationPresent(row: Pick<ContextTypeRow, 'cells'>, turn: TurnMountContext, operation: string): boolean {
  return turnCellGateFor(row, turn).operationPresent(operation);
}

/**
 * 2.2.8 (M43 `r7tzdg5b` rule `project-addressing`, M77 `n9aokqj2`, brief
 * §5.1): does a turn of this row declare `project` on the read `operation`
 * (default `get_sections`, the read `spec-explore` is built around) — the
 * read is in the turn and its `project` target's cell toward others passes
 * levels 1, 4 and 5? The same decision the assembly makes when it keeps or
 * withdraws the parameter (`gateServerByCells`), so the prompt promises
 * `project` only where the tool carries it.
 */
export function turnDeclaresReadProject(
  row: Pick<ContextTypeRow, 'cells'>,
  turn: TurnMountContext,
  operation = 'get_sections',
): boolean {
  const gate = turnCellGateFor(row, turn);
  const rec = gate.access.cells?.[operation];
  const element = rec ? projectReadTarget(operation, rec) : undefined;
  return element !== undefined && gate.operationPresent(operation) && targetParamDeclared(operation, element, gate.access);
}

/**
 * 2.2.18 (M45 `45ftkn3d`, `vof0iiji`): which halves of `spec-explore`'s read
 * tools declare `project` in a turn of this row — the page reads when
 * `pages:read` toward others passes presence evaluation (`get_sections`), the
 * entity reads when `entities:read` does (`get_entities`). Either is enough
 * for `spec-explore` to read another project; whichever project type's modes
 * make the cell pass, the answer is the cells', never the type's name.
 */
export function turnSpecExploreProjectReads(
  row: Pick<ContextTypeRow, 'cells'>,
  turn: TurnMountContext,
): { pages: boolean; entities: boolean } {
  return {
    pages: turnDeclaresReadProject(row, turn, 'get_sections'),
    entities: turnDeclaresReadProject(row, turn, 'get_entities'),
  };
}

/**
 * 2.2.8 (M77 `n9aokqj2`, M46 `exchr4q9`; brief §5.4): does a turn of this row
 * declare the target parameter `param` of `operation` — the operation is in
 * the turn and the parameter's cell toward others (from the record's `cele`)
 * passes levels 1, 4 and 5? `runTransagent`'s `project` (`spawn_child_turn`,
 * `threads:dispatch`) is declared exactly then — whichever project type's
 * cell toward others passes presence evaluation.
 */
export function turnDeclaresTargetParam(
  row: Pick<ContextTypeRow, 'cells'>,
  turn: TurnMountContext,
  operation: string,
  param: string,
): boolean {
  const gate = turnCellGateFor(row, turn);
  const element = gate.access.cells?.[operation]?.cele.find((t) => t.parametr === param);
  return element !== undefined && gate.operationPresent(operation) && targetParamDeclared(operation, element, gate.access);
}

/**
 * 2.2.8 (M31 `2y6f9py8`, `qtqqqwfp`; brief §5.3): the turn's cells toward each
 * project — levels 1, 2, 4 and 5 over this row and turn, with the relation
 * `access` (the project's `config.access` as read by the caller). Returns a
 * function of the project id; an empty list means the turn has no connection
 * with that project. Feeds the `cells` field of `list_projects` in the
 * `internal` channel and the peers `<workspace_projects>` lists.
 */
export function turnProjectCells(
  row: Pick<ContextTypeRow, 'cells'>,
  turn: TurnMountContext,
  access: AccessConfig | undefined,
): (projectId: string) => string[] {
  const gate = turnCellGateFor(row, turn);
  const ctx = { ...gate.access, source: { ...gate.access.source, ...(access ? { access } : {}) } };
  return (projectId) => turnCellsToward(projectId, ctx);
}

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
 * The assembly, in order (brief §3.2). `buildPool` builds the host pool
 * restricted to the selector (`ProjectPluginHost.buildMcpServers({ include })`):
 * every pool server except those a handler builder owns (the host server wins
 * a name collision) and, outside a workflow sub-thread, the servers of the pin.
 * `handlerServers` are the handler's own host servers by name — a builder
 * returning `null` (e.g. `patch-tools` with no `patch_path`) mounts nothing;
 * `pluginServerNames` are the servers whose tools a plugin, not this repo,
 * decided (their cell is `entities:<action>`).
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
  // Step 5's condition: the engine tools exist only in a thread with `workflow_step_pin`.
  const pinned = args.turn.workflowStep === true;
  const excluded = (name: string) => isPinMountedServer(name) && !pinned;
  const handlerNames = new Set(Object.keys(args.handlerServers));
  const handlerEntries: TurnServerEntry[] = [];
  for (const name of handlerNames) {
    if (excluded(name)) continue;
    const server = args.handlerServers[name]!();
    if (server) handlerEntries.push({ name, server });
  }
  const merged = [
    ...args.buildPool((name) => !handlerNames.has(name) && !excluded(name)),
    ...handlerEntries,
  ];
  // Steps 1–4: one cell filter.
  const gate = turnCellGateFor(args.row, args.turn);
  const out: TurnServerEntry[] = [];
  for (const { name, server } of merged) {
    /**
     * Step 5 (M44 `7q3ny9bb`, M66 `8icfbtzp`) — a server of the pin
     * ({@link PIN_MOUNTED_SERVERS}) is mounted outside the row's cells: its
     * tools pass in every value, though each has an operation record
     * (`submit_result` is `workflow-runs:write`).
     */
    if (isPinMountedServer(name)) {
      out.push({ name, server });
      continue;
    }
    const gated = gateServerByCells(gate, name, server, args.pluginServerNames, args.overlayServerNames);
    if (gated) out.push({ name, server: gated });
  }
  return out;
}
