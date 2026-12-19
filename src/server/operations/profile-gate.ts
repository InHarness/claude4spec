/**
 * The profile gate — where "an operation outside the profile is not callable"
 * stops being a sentence and becomes a filter.
 *
 * The gate has to act while the TOOL LIST is being built. Checking the profile
 * inside a handler would be too late in the way that matters: the operation would
 * still appear in `tools/list`, so the model would still see it, plan around it,
 * call it, and get a refusal it has to recover from. Removing it from the list
 * means the model never knew it existed — which is the actual contract ("the
 * caller gets: unknown tool").
 *
 * ## What is gated, and what is deliberately not
 *
 * A tool is admitted iff the profile admits its operation class. Where that
 * class comes from depends on whose server the tool is on, and the split is the
 * whole design:
 *
 * - **Host-owned servers** (`entity-tools`, `reference-tools`, `page-tools`,
 *   `release-tools`, `plan-tools`, `brief-tools`, `c4s-tools`,
 *   `workspace-tools`, `transagent-tools`) — the class is the host catalog's
 *   row. Every host `mcp-tool` record is pointed at by a `spec-operation`
 *   record, with no exception — every tool of `workflow-tools` included (M43
 *   `p3th8bt4`) — and a host tool without a record has no cell, so the gate
 *   does not admit it (M44 `3f5ej79s`): a host tool that resolves to no row,
 *   or to a row without `dzialanie`, is withheld from every profile. 2.2.8:
 *   the row carries the cell `przedmiot:dzialanie` instead of a class; the
 *   class is derived from the cell (`operationClassOf`, `profiles.ts`) as a
 *   temporary adapter, so every profile keeps its tool set. 2.2.10:
 *   `implementation-tools`'s `list_commands`, `run_command` and
 *   `get_dependencies` have their rows (`core-operations.ts`), so no host
 *   tool is left without one; a tool added to a host server without its row
 *   is not in any turn until the row is written. That `workflow-tools` is in every workflow sub-thread is not this gate's
 *   doing: the step pin mounts it outside the cells
 *   (`../services/pin-mounted-servers.ts`, M44 `7q3ny9bb`).
 *
 * - **Plugin servers** (`${type}-tools`, and any server a plugin registered
 *   while mounting) — the class is the PLUGIN'S OWN DECLARATION, never the host
 *   catalog (2.1.78, M44 / M13 `sxzegart`): the `operationClass` the tool was
 *   registered with through `mcpTool()`'s sixth argument, honoured only when the
 *   server comes from a BASE-layer envelope (workspace, npm/preinstalled,
 *   built-in `plugins/<pkg>/src/` in both variants, prebuilt). A tool with no
 *   declaration is `write`; a tool of a project-local OVERLAY envelope is
 *   `write` whatever it declares. `annotations.readOnlyHint` is never an input:
 *   it is a hint published to foreign clients, which the host does not vouch
 *   for. The profile picks by class alone and does not know where a tool came
 *   from; the origin only decides whether the declaration is trusted — so the
 *   catalog still "does not know profiles", and a plugin declares a class, not
 *   membership in a profile. 2.2.8 (brief §3.2): the declaration is the action
 *   of the tool's cell `entities:<action>` ({@link pluginToolCell}); the
 *   turn's cell filter and the prompt read that cell ({@link turnToolCell}),
 *   and the class this gate reads is the same action.
 *
 * The trust model: the gate guards against a MISCLASSIFICATION, not against a
 * malicious plugin — plugin code runs in the host process anyway. So the trust
 * boundary sits where the operator picks packages (the base), not where a
 * project repository brings code in (the overlay).
 *
 * The asymmetry is the point. On the surface this repo controls, an omission is a
 * gap someone can see and fix; on the surface it does not, an omission is a hole.
 *
 * ## Rebuilding rather than mutating
 *
 * A server whose tools all survive is returned untouched — no rebuild, no new
 * SDK server. A server that loses some is rebuilt from the surviving
 * declarations, and one that loses all of them is dropped entirely rather than
 * mounted empty. Rebuilding is cheap and safe here because these handles are
 * already built fresh per turn.
 */

import type { ChatContextType } from '../../shared/entities.js';
import type { SubjectId } from '../../shared/subjects.js';
import type { McpServerFactory, McpToolDeclaration, McpToolOperationClass } from '../../shared/plugin-host/mcp.js';
import { ENTITIES_SUBJECT } from '../../shared/subjects.js';
import { createMcpServer } from '../plugin-runtime/create-mcp-server.js';
import type { McpToolDefinition } from '@inharness-ai/agent-adapters';
import { evaluateAccess, targetParamDeclared, toolPresent as operationToolPresent, TOWARD_SELF } from '../access/evaluate.js';
import {
  declaresParam,
  INTERNAL_ARTIFACT_READS_WITHOUT_PROJECT,
  PROJECT_ADDRESSED_READ_SERVERS,
  projectReadTarget,
  refusingProjectParam,
  withoutProjectParam,
} from './addressing.js';
import type { AccessSource, AccessTurnContext } from '../access/evaluate.js';
import { turnCellFilter } from '../access/turn-modifiers.js';
import type { TurnModifierFacts } from '../access/turn-modifiers.js';
import { rowCells } from '../services/context-types/row.js';
import type { ContextTypeRow } from '../services/context-types/row.js';
import { CATALOG, type OperationAction, type OperationCatalog } from './catalog.js';
import { registerCoreOperations } from './core-operations.js';
import { hostToolClass, resolveHostToolRecord, type HostToolChannel } from './host-tool-record.js';
import type { OperationCell } from './operation-cells.js';
import { connectionToolPresent } from '../access/connection.js';
import type { ConnectionAccessContext } from '../access/connection.js';
import {
  connectionSource,
  mcpChannelOperationCells,
  PROFILES,
  type ConnectionScope,
  type OperationClass,
} from './profiles.js';

/**
 * The single seeding point of the process-wide catalog.
 *
 * Done here, at module init, because this is the module whose answers are WRONG
 * rather than merely absent on an unseeded catalog: `toolAdmittedByProfile`
 * withholds a host tool without a record (M44 `3f5ej79s`), so an unseeded
 * catalog would silently strip every host tool from every profile.
 * `registerCoreOperations` is idempotent, so importing this from several places
 * is safe.
 */
registerCoreOperations();

/** Where a plugin server's code came from — decides whether its declarations are trusted. */
export type PluginServerLayer = 'base' | 'overlay';

/**
 * 2.2.8 (brief §3.2, M44 `7q3ny9bb`, M13 `yyq2ywp9`, M33 `sxzegart`) — the cell
 * of one mounted tool: its subject and its action. A host tool's cell is the
 * one of its operation record; a plugin tool's cell is `entities:<action>`.
 */
export interface ToolCell {
  readonly przedmiot: SubjectId;
  readonly dzialanie: OperationAction;
}

/** The cell of a plugin tool: `entities:read` or `entities:write`, never `dispatch`. */
export interface PluginToolCell extends ToolCell {
  readonly przedmiot: typeof ENTITIES_SUBJECT;
  readonly dzialanie: McpToolOperationClass;
}

/**
 * 2.2.8 (brief §3.2 "Plugin tool", M13 `yyq2ywp9`, M33 `sxzegart`) — the cell
 * of a tool of a plugin server (any server registered while an envelope
 * mounted, under any name): `entities:<action>`, the action being the one the
 * plugin declared with `mcpTool(..., operationClass)`.
 *
 * - a base-layer envelope's `'read'` gives `entities:read`;
 * - no declaration gives `entities:write`;
 * - a project-local overlay envelope gives `entities:write` whatever it
 *   declares — `trustProjectPlugins` consent loads the overlay, it does not
 *   make its declarations honoured (M33 `h5dn8blq`);
 * - a plugin never declares `dispatch`: `mcpTool` refuses anything but
 *   `'read'` / `'write'`, and any other value reaching here is ignored, so it
 *   gives `entities:write`;
 * - `annotations` (`readOnlyHint` and the rest) are never an input: a hint for
 *   a foreign client, not a declaration the host vouches for.
 *
 * The globally registered host servers of the pool (`reference-tools`,
 * `release-tools`) are not plugin servers: their tools take the cells of their
 * records ({@link turnToolCell}).
 */
export function pluginToolCell(
  tool: { readonly operationClass?: unknown },
  opts: { overlay?: boolean } = {},
): PluginToolCell {
  const dzialanie: McpToolOperationClass = !opts.overlay && tool.operationClass === 'read' ? 'read' : 'write';
  return { przedmiot: ENTITIES_SUBJECT, dzialanie };
}

/**
 * 2.2.8 (brief §3.2) — the cell of one mounted tool, the ONE definition shared
 * by the turn's cell filter ({@link turnCellGate}) and the prompt composition
 * (the plan-mode list, M48): a plugin tool's {@link pluginToolCell}; a host
 * tool's record cell (found by name, else by a rendering in the tool's
 * channel). `undefined` is a host tool with no record, or whose record lacks
 * `przedmiot` / `dzialanie`: it has no cell and fails closed.
 */
export function turnToolCell(
  tool: { readonly name: string; readonly operationClass?: unknown },
  where: TurnToolLocation,
  cells: Readonly<Record<string, OperationCell>> = hostOperationCells(),
): ToolCell | undefined {
  return resolveTurnTool(tool, where, cells)?.cell;
}

/**
 * The resolution behind {@link turnToolCell}: the tool's cell and, for a host
 * tool, the catalog name of the record that gave it (the turn's cell filter
 * evaluates presence by that operation, so `except` and the companion rule
 * apply). A plugin tool has no record. `undefined` — no cell, fail closed.
 */
function resolveTurnTool(
  tool: { readonly name: string; readonly operationClass?: unknown },
  where: TurnToolLocation,
  cells: Readonly<Record<string, OperationCell>>,
): { readonly cell: ToolCell; readonly record?: string } | undefined {
  if (where.plugin || where.overlay) return { cell: pluginToolCell(tool, { overlay: where.overlay }) };
  const record = resolveHostToolRecord(tool, { server: where.server, channel: where.channel ?? 'internal' });
  const cell = record ? cells[record.name] : undefined;
  if (!record || !cell) return undefined;
  return { cell: { przedmiot: cell.przedmiot, dzialanie: cell.dzialanie }, record: record.name };
}

/**
 * 2.1.79 (M44) — the EFFECTIVE class of one mounted tool: the class view kept
 * for the external MCP gate ({@link gateServer}) and for the host branch of
 * the plan-mode list (M48). A plugin tool's cell — the one the turn's cell
 * filter and the prompt read — is defined by {@link pluginToolCell} /
 * {@link turnToolCell}; the plugin branch below only returns its action.
 *
 * The SERVER that exposes the tool decides the source of the class — never the
 * existence of an operation record:
 * - (a) a plugin server (any server registered while an envelope mounted, under
 *   any name): the `operationClass` it declared in `mcpTool`, honoured only for
 *   a base-layer envelope — `write` for a project-local overlay;
 * - (b) no declaration on a plugin server: `write` — even when the operation
 *   has a `spec-operation` record (`link_dto`, `unlink_dto`): the record stays
 *   in the catalog for channels and renderings, it is not an input here;
 * - (c) a host server: the class of the tool's host record — 2.1.83, found by
 *   {@link resolveHostToolRecord}, the one definition the plan-mode list uses
 *   too: the row named after the tool, else the row whose declared renderings
 *   name `<server>.<tool>` in its channel (`runTransagent` → `spawn_child_turn`,
 *   `turn`; `entity-tools.describe_entity_type` → `describe_types`, `read`).
 *   The rendering step needs `opts.server`; without it only the name applies.
 *
 * `undefined` means a host tool with no record (neither by name nor by a
 * declared rendering). No tool of `workflow-tools` is one: each resolves to
 * its row in the `internal` channel (M43 `p3th8bt4`). M44 `3f5ej79s` gives
 * such a tool no cell, so the gate does not admit it, and the plan-mode list
 * does not name it (see the module comment).
 * `annotations.readOnlyHint` is never an input.
 */
export function effectiveToolClass(
  tool: string | Pick<McpToolDeclaration, 'name' | 'operationClass'>,
  opts: { plugin?: boolean; overlay?: boolean; server?: string; channel?: HostToolChannel } = {},
): OperationClass | undefined {
  const decl = typeof tool === 'string' ? { name: tool } : tool;
  /**
   * A plugin's tool: the class it declared (base only), else `write`. The host
   * catalog is deliberately not consulted: a row for a HOST operation says
   * nothing about a plugin's tool that happens to share its name (a plugin
   * shipping `update_plan` would otherwise be classified `plan` and admitted to
   * `ask`), and an undeclared plugin tool is treated as the write it may well
   * be — `ask`'s only other restraint, forced plan mode, does not apply to MCP.
   */
  if (opts.plugin || opts.overlay) return pluginToolCell(decl, { overlay: opts.overlay }).dzialanie;
  // A row kept for a plugin-rendered operation (`link_dto` / `unlink_dto`) speaks
  // for the plugin's server, never for a host tool — the resolver skips it.
  return hostToolClass(decl, { server: opts.server, channel: opts.channel });
}

/**
 * Does this profile admit the tool? The profile picks by the tool's effective
 * class alone ({@link effectiveToolClass}). There is no exception for the
 * engine's tools: every tool of `workflow-tools` has a record and is classed
 * by it (that the pin mounts the server outside the cells is the turn
 * assembly's, `../services/pin-mounted-servers.ts`, not this gate's). A host
 * tool without a record (or whose record has no class) has no cell and is not
 * admitted (M44 `3f5ej79s`, see the module comment).
 */
export function toolAdmittedByProfile(
  profile: GateProfile,
  tool: string | Pick<McpToolDeclaration, 'name' | 'operationClass'>,
  opts: { plugin?: boolean; overlay?: boolean; server?: string; channel?: HostToolChannel } = {},
): boolean {
  const cls = effectiveToolClass(tool, opts);
  // A host tool without a record has no cell: not admitted (M44 3f5ej79s).
  if (cls === undefined) return false;
  return profileClasses(profile).has(cls);
}

/**
 * 2.1.88 (M43 `l3route0`, M44 `3f5ej79s`) — what the gate filters by: a profile
 * name of the `mcp` channel's table ({@link PROFILES}), or the admitted classes
 * themselves. 2.2.8: a turn no longer filters by classes — it uses the cell
 * filter ({@link turnCellGate}); rows carry no `Klasy operacji` column.
 */
export type GateProfile = ChatContextType | ReadonlySet<OperationClass>;

function profileClasses(profile: GateProfile): ReadonlySet<OperationClass> {
  return typeof profile === 'string' ? PROFILES[profile].operationClasses : profile;
}

/**
 * Filter one server's tools down to what the profile admits.
 * Returns `null` when nothing survives — the caller should not mount it at all.
 *
 * `pluginServerNames` carries the plugin servers (see {@link pluginServerNamesFor}),
 * i.e. the ones whose contents the host did not write; `overlayServerNames` the
 * subset of them that came from a project-local overlay. Omitting them keeps the
 * host-server rule for every server, which is only correct when the caller knows
 * none of them are plugin-contributed. `channel` is where the server is mounted
 * — `internal` for a turn, `mcp` for the external surface — and picks which
 * declared renderings resolve a host tool's record.
 */
export function gateServer(
  profile: GateProfile,
  name: string,
  server: McpServerFactory,
  pluginServerNames?: ReadonlySet<string>,
  overlayServerNames?: ReadonlySet<string>,
  channel: HostToolChannel = 'internal',
): McpServerFactory | null {
  const declared = server.tools;
  // No captured declarations (a hand-rolled or pre-0.2.13 handle) — nothing to
  // enumerate, so nothing to filter. Passed through, as the coarse gate always did.
  if (!declared || declared.length === 0) return server;

  const overlay = overlayServerNames?.has(name) === true;
  const plugin = overlay || pluginServerNames?.has(name) === true;
  const kept = declared.filter((t) => toolAdmittedByProfile(profile, t, { plugin, overlay, server: name, channel }));
  if (kept.length === declared.length) return server;
  if (kept.length === 0) return null;

  return createMcpServer({
    name,
    // `McpToolDeclaration` is the host-owned structural view of exactly the
    // objects `mcpTool()` produced; handing them back to the builder rebuilds the
    // same tools minus the withheld ones (their declared class included).
    tools: kept as unknown as McpToolDefinition[],
  });
}

/** Apply the gate across a whole server map. */
export function gateServers(
  profile: GateProfile,
  servers: Array<{ name: string; server: McpServerFactory }>,
  pluginServerNames?: ReadonlySet<string>,
  overlayServerNames?: ReadonlySet<string>,
): Array<{ name: string; server: McpServerFactory }> {
  const out: Array<{ name: string; server: McpServerFactory }> = [];
  for (const { name, server } of servers) {
    const gated = gateServer(profile, name, server, pluginServerNames, overlayServerNames);
    if (gated) out.push({ name, server: gated });
  }
  return out;
}

/**
 * The plugin servers of a project — the servers whose tools a plugin, not this
 * repo, decided: the `${type}-tools` server of each active entity type, plus
 * every server a plugin registered while mounting (`layers`, recorded by the
 * project host at `mountBackend`).
 *
 * The `${type}-tools` names come from the same convention `manifest-adapter`
 * uses when it lowers the declarative `backend.mcpServer` slot, so the set
 * cannot drift from what is actually mounted.
 */
export function pluginServerNamesFor(
  types: readonly string[],
  layers?: ReadonlyMap<string, PluginServerLayer>,
): ReadonlySet<string> {
  const out = new Set(types.map((t) => `${t}-tools`));
  for (const name of layers?.keys() ?? []) out.add(name);
  return out;
}

/** The plugin servers that came from a project-local overlay envelope (their declarations are ignored). */
export function overlayServerNamesFor(layers?: ReadonlyMap<string, PluginServerLayer>): ReadonlySet<string> {
  const out = new Set<string>();
  for (const [name, layer] of layers ?? []) if (layer === 'overlay') out.add(name);
  return out;
}

// ── the turn's cell filter (2.2.8, brief §3.2, M44 `3f5ej79s`) ──────────────────

/**
 * The cell records of the host catalog, by catalog name: every host row that
 * carries `przedmiot` and `dzialanie`, with its `cele` and `towarzyszy`. A row
 * missing either field (reported by the catalog audit as `missing-przedmiot` /
 * `missing-dzialanie`) is left out, so its tools have no cell and fail closed,
 * exactly like a host tool with no record at all. A plugin row never speaks
 * for a host tool.
 */
export function hostOperationCells(catalog: OperationCatalog = CATALOG): Readonly<Record<string, OperationCell>> {
  const out: Record<string, OperationCell> = {};
  for (const op of catalog.list()) {
    if (op.contributedBy === 'plugin') continue;
    if (op.przedmiot === undefined || op.dzialanie === undefined) continue;
    out[op.name] = { przedmiot: op.przedmiot, dzialanie: op.dzialanie, cele: op.cele, towarzyszy: op.towarzyszy };
  }
  return out;
}

/** What the turn's cell filter is built from: the row, the source project and the turn modifiers' facts. */
export interface TurnCellGateInput {
  readonly row: Pick<ContextTypeRow, 'cells'>;
  readonly source: AccessSource;
  readonly facts: TurnModifierFacts;
  /** The operation cell records; default {@link hostOperationCells}. */
  readonly cells?: Readonly<Record<string, OperationCell>>;
}

/** Where one tool sits: its server, whether that server is a plugin's (and from an overlay), its channel. */
export interface TurnToolLocation {
  readonly server: string;
  readonly plugin?: boolean;
  readonly overlay?: boolean;
  readonly channel?: HostToolChannel;
}

/**
 * The turn's cell filter (brief §3.2 steps 1–4): one answer for "is this tool
 * in the turn?", shared by the turn assembly and by every turn-scoped decision
 * that needs it (the transagent dispatcher, the `<tooling>` inventory).
 */
export interface TurnCellGate {
  /** The presence context: source, row cells (base cells merged), level-5 filter, cell records. */
  readonly access: AccessTurnContext;
  /** Is the catalog operation in the turn (levels 1, 4, 5; `except`; companion rule)? */
  operationPresent(operation: string): boolean;
  /** Is this mounted tool in the turn? */
  toolPresent(tool: Pick<McpToolDeclaration, 'name' | 'operationClass'>, where: TurnToolLocation): boolean;
  /**
   * 2.2.8 (M43 `r7tzdg5b` rule `project-addressing`, M77 `n9aokqj2`, brief
   * §5.1): is the `project` parameter of this read declared in the turn — its
   * cell toward others (from the record's `cele`) passes levels 1, 4 and 5?
   * `null` when the rule does not govern the tool (a plugin tool, a write, an
   * excluded or unrecorded operation, no `project` target).
   */
  projectParamDeclared(tool: Pick<McpToolDeclaration, 'name' | 'operationClass'>, where: TurnToolLocation): boolean | null;
}

/**
 * Builds the turn's cell filter.
 *
 * - **Host tool:** its record is found by name, else by a rendering in the
 *   tool's channel (`internal` for a turn: renderings from `internalTools`
 *   only); the record's `przedmiot` + `dzialanie` is its cell and `cele` its
 *   target parameters. The tool is in the turn when the operation passes
 *   presence (M77 `n9aokqj2`): the Capability Model (level 1), the row's
 *   `self` / `others` with the base cells and minus `except` (level 4), the
 *   turn modifiers (level 5); a companion follows its dispatch. A host tool
 *   with no record, or whose record lacks `przedmiot` / `dzialanie`, has no
 *   cell and is NOT let through (fail closed).
 * - **Plugin tool** (brief §3.2): the cell `entities:<action>`
 *   ({@link pluginToolCell}), the action being the plugin's declared
 *   `operationClass` for a base-layer envelope, `write` without a declaration
 *   or for a project-local overlay. It passes presence toward its own project
 *   like any cell: the Capability Model, the row, the turn modifiers.
 */
export function turnCellGate(input: TurnCellGateInput): TurnCellGate {
  const cells = input.cells ?? hostOperationCells();
  const modifiers = turnCellFilter(input.facts, (name) => cells[name]);
  const access: AccessTurnContext = { source: input.source, row: rowCells(input.row), modifiers, cells };
  const operationPresent = (operation: string): boolean => operationToolPresent(operation, access);
  return {
    access,
    operationPresent,
    toolPresent: (tool, where) => {
      const resolved = resolveTurnTool(tool, where, cells);
      // No record, or a record without its cell: fail closed.
      if (!resolved) return false;
      // A host tool: presence of its operation (`except`, companion rule included).
      if (resolved.record !== undefined) return operationPresent(resolved.record);
      // A plugin tool: its cell `entities:<action>` toward its own project.
      return evaluateAccess({
        source: access.source,
        toward: TOWARD_SELF,
        subject: resolved.cell.przedmiot,
        action: resolved.cell.dzialanie,
        row: access.row,
        modifiers,
        mode: 'presence',
      }).pass;
    },
    projectParamDeclared: (tool, where) => {
      const resolved = resolveTurnTool(tool, where, cells);
      if (!resolved || resolved.record === undefined) return null;
      const rec = cells[resolved.record];
      const element = rec ? projectReadTarget(resolved.record, rec) : undefined;
      if (!element) return null;
      return targetParamDeclared(resolved.record, element, access);
    },
  };
}

/**
 * 2.2.8 (M43 `r7tzdg5b`, brief §5.1) — the declarations of one server's tools
 * in the `internal` channel under rule `project-addressing`: a read of
 * `reference-tools` / `entity-tools` whose `project` the turn does not declare
 * ({@link TurnCellGate.projectParamDeclared} `false`) loses it from its input
 * and refuses a `project` passed anyway ({@link withoutProjectParam}).
 * Criterion 5.6-04 (M10 `m10mcp00`, M21 `01ytpznn`): a plan, brief or patch
 * read ({@link INTERNAL_ARTIFACT_READS_WITHOUT_PROJECT}, found by its host
 * record) never declares `project` and refuses one passed anyway
 * ({@link refusingProjectParam}). Other servers, channels and tools are
 * returned as they are.
 */
function declareProjectParams(
  gate: TurnCellGate,
  name: string,
  tools: readonly McpToolDeclaration[],
  where: TurnToolLocation,
): readonly McpToolDeclaration[] {
  if ((where.channel ?? 'internal') !== 'internal' || where.plugin || where.overlay) return tools;
  const addressedServer = PROJECT_ADDRESSED_READ_SERVERS.has(name);
  let changed = false;
  const out = tools.map((t) => {
    if (addressedServer) {
      if (!declaresParam(t.inputSchema) || gate.projectParamDeclared(t, where) !== false) return t;
      changed = true;
      return withoutProjectParam(t);
    }
    const record = resolveHostToolRecord(t, { server: where.server, channel: 'internal' });
    if (!record || !INTERNAL_ARTIFACT_READS_WITHOUT_PROJECT.has(record.name)) return t;
    const refusing = refusingProjectParam(t);
    if (refusing !== t) changed = true;
    return refusing;
  });
  return changed ? out : tools;
}

/**
 * Filter one server's tools through the turn's cell filter. Returns the server
 * untouched when every tool passes, a rebuilt server with the survivors, or
 * `null` when nothing is left — a server is mounted only when at least one of
 * its tools is in the turn. A handle that declares no tools cannot be
 * enumerated, so no tool of it is known to pass: it is not mounted.
 */
export function gateServerByCells(
  gate: TurnCellGate,
  name: string,
  server: McpServerFactory,
  pluginServerNames?: ReadonlySet<string>,
  overlayServerNames?: ReadonlySet<string>,
  channel: HostToolChannel = 'internal',
): McpServerFactory | null {
  const declared = server.tools;
  if (!declared || declared.length === 0) return null;
  const overlay = overlayServerNames?.has(name) === true;
  const plugin = overlay || pluginServerNames?.has(name) === true;
  const where: TurnToolLocation = { server: name, plugin, overlay, channel };
  const present = declared.filter((t) => gate.toolPresent(t, where));
  if (present.length === 0) return null;
  // 2.2.8 (M43 `r7tzdg5b`): a read's `project` stays only where the turn declares it.
  const kept = declareProjectParams(gate, name, present, where);
  if (kept.length === declared.length && kept.every((t, i) => t === declared[i])) return server;
  return createMcpServer({ name, tools: kept as unknown as McpToolDefinition[] });
}

// ── the external connection's cell gate (2.2.8, M12 `ecawzsbr`, M77 `nwxg2305`) ──

/**
 * The profile gate of an external MCP connection: one answer for "is this tool
 * on the connection?".
 */
export interface ConnectionCellGate {
  /** The connection form of the access evaluation: source, profile cells, `mcp`-channel records. */
  readonly access: ConnectionAccessContext;
  /** Is this mounted tool on the connection? `where.channel` is ignored: always `mcp`. */
  toolPresent(tool: Pick<McpToolDeclaration, 'name' | 'operationClass'>, where: TurnToolLocation): boolean;
}

/**
 * Builds the gate of an external connection of the registry profile `profile`
 * (the one the `mcp` channel renders: `patch` → `chat`) in the project
 * `scope` (brief §3.5):
 *
 * - **Host tool:** its record is found by name, else by a rendering in the
 *   `mcp` channel only; the tool is on the connection when the operation
 *   passes the connection form of the evaluation (`connectionToolPresent`):
 *   the Capability Model and the profile's cells — `self` with the base
 *   cells, minus `except` — with NO turn modifier. A parameter pointing at
 *   another project is not evaluated. No record, or a record without its
 *   cell: not on the connection (fail closed).
 * - **Plugin tool:** its cell `entities:<action>` ({@link pluginToolCell})
 *   toward the connection's project, on the same profile.
 */
export function connectionCellGate(profile: ChatContextType, scope: ConnectionScope = {}): ConnectionCellGate {
  const cells = mcpChannelOperationCells();
  const access: ConnectionAccessContext = { source: connectionSource(scope), profile: PROFILES[profile].cells, cells };
  return {
    access,
    toolPresent: (tool, where) => {
      const resolved = resolveTurnTool(tool, { ...where, channel: 'mcp' }, cells);
      if (!resolved) return false;
      if (resolved.record !== undefined) return connectionToolPresent(resolved.record, access);
      return evaluateAccess({
        source: access.source,
        toward: TOWARD_SELF,
        subject: resolved.cell.przedmiot,
        action: resolved.cell.dzialanie,
        row: access.profile,
        modifiers: null,
        mode: 'presence',
      }).pass;
    },
  };
}

/**
 * Filter one server's tools through an external connection's gate. Returns the
 * server untouched when every tool passes, a rebuilt server with the
 * survivors, or `null` when nothing is left. A handle that declares no tools
 * cannot be enumerated: it is not mounted.
 */
export function gateServerForConnection(
  gate: ConnectionCellGate,
  name: string,
  server: McpServerFactory,
  pluginServerNames?: ReadonlySet<string>,
  overlayServerNames?: ReadonlySet<string>,
): McpServerFactory | null {
  const declared = server.tools;
  if (!declared || declared.length === 0) return null;
  const overlay = overlayServerNames?.has(name) === true;
  const plugin = overlay || pluginServerNames?.has(name) === true;
  const kept = declared.filter((t) => gate.toolPresent(t, { server: name, plugin, overlay, channel: 'mcp' }));
  if (kept.length === declared.length) return server;
  if (kept.length === 0) return null;
  return createMcpServer({ name, tools: kept as unknown as McpToolDefinition[] });
}

/** Exported for the gating test: the tool names a profile withholds from a server. */
export function withheldTools(
  profile: ChatContextType,
  declared: readonly McpToolDeclaration[],
  opts: { plugin?: boolean; overlay?: boolean; server?: string; channel?: HostToolChannel } = {},
): string[] {
  return declared.filter((t) => !toolAdmittedByProfile(profile, t, opts)).map((t) => t.name);
}
