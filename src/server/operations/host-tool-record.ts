/**
 * 2.1.83 (M44 "Klasa narzędzia dla bramki profilu", L15) — the ONE definition of
 * a host-server tool's operation record, shared by both questions asked about
 * such a tool: the profile gate (is the tool in the turn — `effectiveToolClass`)
 * and the plan-mode "Do not call" list (would calling it change something —
 * M48 `<claude4spec_plan_mode>`). Before 2.1.83 the two looked the record up two
 * ways (the gate by name only, the list by name then by rendering), so
 * `runTransagent` had a record for the list and none for the gate.
 *
 * Resolution order:
 * 1. the catalog row NAMED after the tool (`decl.name`);
 * 2. failing that, the row whose declared renderings (`renderings`, each
 *    `'<server>.<tool>'`) name this tool in its channel — for a turn's tools the
 *    channel is `internal`. So `transagent-tools.runTransagent` resolves to
 *    `spawn_child_turn` (`transagent`) and `entity-tools.describe_entity_type` to
 *    `describe_types` (`read`);
 * 3. neither: `undefined` — no effective class (the gate passes the tool
 *    through, it is never `write`: that rule is for plugin servers only), and
 *    the plan-mode list does not name it.
 *
 * 2.1.198 (M44 `3f5ej79s`, L3 `g8adono9`): the gate's class is the record's
 * `klasa` field (`opClass`). A record found here WITHOUT a class still answers
 * the plan-mode question (its effects are declared), but the gate treats the
 * tool as one without a record — no effective class, let through — and the
 * catalog audit reports the row as `missing-klasa` ({@link hostToolClass}).
 *
 * A row a plugin contributed (`link_dto` / `unlink_dto`) never speaks for a
 * host tool, by name or by rendering. Only HOST-server tools are resolved here:
 * a plugin server's tool takes its class from its own `operationClass`
 * declaration, never from the host catalog.
 */

import { CATALOG, type OperationClass, type OperationDeclaration } from './catalog.js';
import { registerCoreOperations } from './core-operations.js';

// Idempotent — an unseeded catalog would resolve every host tool to `undefined`.
registerCoreOperations();

/** The agentic channels a tool is rendered in (`renderings` keys). */
export type HostToolChannel = 'internal' | 'mcp';

export interface HostToolLocation {
  /**
   * The host server exposing the tool. Without it only step 1 (by name) can
   * apply: a rendering is `'<server>.<tool>'`, and guessing the server would let
   * one server's rendering speak for another's tool.
   */
  readonly server?: string;
  /** The channel the tool is mounted in; a turn's tools are `internal` (the default). */
  readonly channel?: HostToolChannel;
}

/**
 * 2.1.103 (M65 L3, second posture) — host servers whose module owns NO catalog
 * operation: none of their tools has a record, by name or by rendering, so a
 * tool is never classed by another module's row merely by sharing its name.
 * (2.1.122: `implementation-tools.get_brief`, the case this was made for, is
 * gone — the engine's `get_run_input` reads the input brief.)
 * ASSUMPTION:catalog-free-host-servers (dev-0011).
 *
 * 2.1.198 (M66 `vk0kul02`, `8icfbtzp`): `workflow-tools` is NOT one of them.
 * Every tool of that server has no record or a record of class `read`:
 * `get_run_overview` and `get_run_diff` resolve to their `read` rows (whose
 * `internal` renderings name them), and `get_my_step`, `validate_result`,
 * `submit_result` and `get_run_input` have no row of their name or rendering,
 * so they pass the turn's profile gate as tools without a record.
 *
 * 2.1.134 (M65 `g6kq8zug`, `pj3hrslu`): `implementation-tools` is NOT one of
 * them any more. M65 is the core of the four code write operations, so
 * `write_code_file`, `smart_replace`, `move_code_file` and `delete_code_file`
 * resolve to their `write`-class rows; `create_patch` and
 * `mark_brief_implemented` resolve to their `brief`-class rows; the command
 * tools (`list_commands`, `run_command`) and `get_dependencies` have no row and
 * pass the gate as tools without a record. Which node of a
 * `brief_implementation` thread calls which tool is still said by the
 * description's prompts (M65 `1zgve19j`).
 */
export const CATALOG_FREE_HOST_SERVERS: ReadonlySet<string> = new Set<string>();

export function resolveHostToolRecord(
  tool: string | { readonly name: string },
  where: HostToolLocation = {},
): OperationDeclaration | undefined {
  const name = typeof tool === 'string' ? tool : tool.name;
  if (where.server !== undefined && CATALOG_FREE_HOST_SERVERS.has(where.server)) return undefined;
  const byName = CATALOG.get(name);
  if (byName && byName.contributedBy !== 'plugin') return byName;
  if (where.server === undefined) return undefined;
  const rendered = `${where.server}.${name}`;
  const channel = where.channel ?? 'internal';
  return CATALOG.list().find(
    (op) => op.contributedBy !== 'plugin' && op.renderings?.[channel]?.includes(rendered) === true,
  );
}

/**
 * 2.1.198 (M44 `3f5ej79s`) — the class the profile gate reads for a host-server
 * tool: the `klasa` of its record. `undefined` both for a tool without a record
 * and for a record without `klasa` — the gate lets either through.
 */
export function hostToolClass(
  tool: string | { readonly name: string },
  where: HostToolLocation = {},
): OperationClass | undefined {
  return resolveHostToolRecord(tool, where)?.opClass;
}
