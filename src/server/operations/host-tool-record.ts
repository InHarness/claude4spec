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
 *    `spawn_child_turn` (`turn`) and `entity-tools.describe_entity_type` to
 *    `describe_types` (`read`);
 * 3. neither: `undefined` — no effective class (the gate passes the tool
 *    through, it is never `write`: that rule is for plugin servers only), and
 *    the plan-mode list does not name it.
 *
 * A row a plugin contributed (`link_dto` / `unlink_dto`) never speaks for a
 * host tool, by name or by rendering. Only HOST-server tools are resolved here:
 * a plugin server's tool takes its class from its own `operationClass`
 * declaration, never from the host catalog.
 */

import { CATALOG, type OperationDeclaration } from './catalog.js';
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
 * M66 (`vk0kul02`): the tools of `workflow-tools` are outside the catalog too and
 * pass the turn's profile gate as tools without a record.
 *
 * 2.1.121: `implementation-tools.mark_brief_implemented` is the declared
 * internal rendering of M21's `mark_brief_implemented` (a `brief`-class row),
 * yet it stays outside the gate's classification here: 2.1.122 (M65
 * `1zgve19j`) the server mounts its whole set in every `brief_implementation`
 * thread, and which node sets the flag is said by the description's prompts
 * (a soft gate). The reading nodes (planner, verifier, reviewer, auditor) run in
 * `code_reader`, which has no such server; builder, fixer and `finalize` run in
 * `brief_implementation`, and the context agent of the `finalize` node — after
 * the auditor's verdict `complete` — is the one that sets the flag (M21
 * `mb8v7ra9`, `ac-uzytkownik-moze-przestawic-implemente`). The same
 * holds for `implementation-tools.create_patch` (M23 `m23mcp01`), the declared
 * internal rendering of `create_patch`: the builder files it (M65).
 */
export const CATALOG_FREE_HOST_SERVERS: ReadonlySet<string> = new Set(['implementation-tools', 'workflow-tools']);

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
