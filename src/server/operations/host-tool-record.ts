/**
 * 2.1.83 (M44 "Klasa narzędzia dla bramki profilu", L15) — the ONE definition of
 * a host-server tool's operation record, shared by both questions asked about
 * such a tool: the profile gate (is the tool in the turn — `effectiveToolClass`)
 * and the "Call only with planMode: true" line of `<claude4spec_plan_mode>`
 * (M48), which reads the record's `plan-mode-delegation` citation. Before 2.1.83 the two looked the record up two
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
 * 3. neither: `undefined` — a host tool without a record. M43 `p3th8bt4` /
 *    M44 `3f5ej79s` say such a tool should not exist (every host `mcp-tool`
 *    record is pointed at by a `spec-operation` record, no exception) and that
 *    it has no cell, so `toolAdmittedByProfile` does not admit it. Every tool
 *    of `workflow-tools` has its row, and 2.2.10 gave `implementation-tools`'s
 *    `list_commands`, `run_command` and `get_dependencies` theirs (2.2.8:
 *    aligned to their `spec-operation` records `list-commands`,
 *    `run-command`, `get-dependencies`), so no host tool of this repo falls
 *    here. The plan-mode list does not name such a
 *    tool.
 *
 * 2.2.8 (M44 `3f5ej79s`, L3 `g8adono9`): the record carries no class any more;
 * the gate's class is derived from the record's cell `przedmiot:dzialanie`
 * (`operationClassOf` in `profiles.ts`, a temporary adapter). A record found
 * here WITHOUT `dzialanie` still answers the plan-mode question (its effects
 * are declared), but the gate treats the tool as one without a record — no
 * effective class, not admitted — and the catalog audit reports the row as
 * `missing-dzialanie` ({@link hostToolClass}).
 *
 * A row a plugin contributed (`link_dto` / `unlink_dto`) never speaks for a
 * host tool, by name or by rendering. Only HOST-server tools are resolved here:
 * a plugin server's tool takes its class from its own `operationClass`
 * declaration, never from the host catalog.
 */

import { CATALOG, type OperationDeclaration } from './catalog.js';
import { registerCoreOperations } from './core-operations.js';
import { operationClassOf, type OperationClass } from './profiles.js';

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
 * 2.2.10 (M43 `p3th8bt4`, M66 `8icfbtzp`): `workflow-tools` is NOT one of
 * them, and none of its tools is a tool without a record: every one resolves
 * to the row whose `internal` renderings name it — `get_run_overview`,
 * `get_run_diff`, `get_run_input`, `get_my_step` and `validate_result` to
 * their `read` rows, `submit_result` to its `write` row (record
 * `submit-result`, cell `workflow-runs:write`). The engine's tools are no
 * exception to "every host tool has an operation record": a different mount
 * condition changes the server, not the existence of the record. The record
 * does not decide whether such a tool is in the turn: the pin mounts the
 * server outside the row's cells (M44 `7q3ny9bb`,
 * `../services/pin-mounted-servers.ts`).
 *
 * 2.1.134 (M65 `g6kq8zug`, `pj3hrslu`): `implementation-tools` is NOT one of
 * them any more. M65 is the core of the four code write operations, so
 * `write_code_file`, `smart_replace`, `move_code_file` and `delete_code_file`
 * resolve to their `write`-class rows; `create_patch` and
 * `mark_brief_implemented` resolve to their `brief`-class rows; 2.2.10: the
 * command tools and `get_dependencies` resolve to their rows too — 2.2.8: the
 * rows of their records, cells `commands:read` (`list_commands`),
 * `commands:dispatch` (`run_command`) and `sources:read` (`get_dependencies`). Which node of a `brief_implementation` thread calls which tool is still
 * said by the description's prompts (M65 `1zgve19j`).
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
 * 2.2.8 (M44 `3f5ej79s`) — the class the profile gate reads for a host-server
 * tool: derived from the cell of its record. `undefined` both for a tool
 * without a record and for a record without `dzialanie` — the gate admits
 * neither.
 */
export function hostToolClass(
  tool: string | { readonly name: string },
  where: HostToolLocation = {},
): OperationClass | undefined {
  const record = resolveHostToolRecord(tool, where);
  return record ? operationClassOf(record) : undefined;
}
