/**
 * L3 — the operation gate built from the context type's value-row cells
 * (M44): the row's cells, narrowed afterwards by the turn modifiers (M44
 * `sf7rtxwi` — plan mode, consultation turn, workflow subthread, delegated
 * thread), decide which operations a caller can reach. The identifiers below
 * still say "profile" (`MCP_CHANNEL_PROFILES`, `?profile=`); they name the
 * value whose row is read, nothing more.
 *
 * That gate is the **only hard gate** on which operations a caller can reach.
 * The word "hard" is the contract: an operation outside the row's cells does
 * not appear in `tools/list` and cannot be invoked by name (the caller gets
 * "unknown tool"). It is a gate, not a sentence in a prompt asking the model
 * not to.
 *
 * The value is fixed when the connection/thread is established and is IMMUTABLE
 * for its whole life. An external connection that names no value gets `chat` —
 * the same row the internal channel renders.
 *
 * 2.1.26 (M12 `ecawzsbr`) — the rendering in the `mcp` channel. The reads
 * COMMON to every profile are the read tools of the discovery core and of the
 * skills registry (the `c4s-reader` server's own), `list_projects` and the
 * release reads; plans go through their explicit-addressing tools.
 *
 * 2.1.121 (M12 `ecawzsbr`) — the `brief` row is gone: M12 requires `pages`, and
 * briefs live only in a Codebase project, so a `brief` connection is refused at
 * set-up like any value outside the table. The threadless brief mount
 * (`brief-tools-*-explicit`) went with it.
 *
 * | profile | operations in the `mcp` channel |
 * |---|---|
 * | `chat` (default) | common reads, plans with their writes, `describe_entity_type`, writes of pages, sections, entities and tags, DTO links, release create/edit, and peer consultation (`ask`) |
 * | `pages_reader` | TRIM to the common reads, plan reads without their writes, `describe_entity_type` and the plugin tools whose action is `read` (base envelopes) — the row's `self` is `*:read` only (2.2.18), so a connection reads and leaves no plan |
 * | `patch` | DEGENERATES to `chat` — see {@link MCP_CHANNEL_PROFILES} |
 *
 * That table is CLOSED in the `mcp` channel: {@link MCP_CHANNEL_PROFILES} names
 * its three rows literally and is not derived from this registry, so a fourth
 * context type added here is refused by the external mount until that table
 * gains a row for it — never silently rendered as the widest profile.
 *
 * (2.1.18, M44 `3f5ej79s`: inside the app `patch` differs from `chat` by one
 * SERVER — it has no `transagent-tools`. That is a turn-mount column below
 * (`transagentTools`), not an operation class: the `mcp` channel exposes no
 * bubble-spawning operation in any profile, so this table is unaffected.)
 *
 * `patch` matching `chat` is deliberate and worth stating: the patch thread's
 * semantics used to be carried by a prompt block, which this channel does not
 * have. The caller reconstructs it on its side by READING the patch with a read
 * operation — so the toolset is `chat`'s, and nothing about a narrower toolset
 * would have carried the missing semantics anyway.
 *
 * The registry filters on {@link OperationClass}, not on individual names: a new
 * catalog entry is gated by the class it declares, so adding an operation cannot
 * silently widen a profile. That is the property the previous design lacked —
 * `McpServerSet` gated whole MCP SERVERS, so it could not express "this profile
 * gets `get_page` but not `create_tag`" when both live on `reference-tools`.
 *
 * 2.2.8 (M12 `ecawzsbr`, M77 `nwxg2305`, M44 `7q3ny9bb`, brief §3.5) — the
 * `mcp` channel no longer filters on classes. A connection profile is the
 * `self` cells of the profile's context-type row with the base cells merged
 * in, and the row's `except` ({@link ProfileDefinition.cells}, built by
 * `connectionProfile` of `access/connection.ts`), counted WITHOUT turn
 * modifiers — a connection has no turn. A tool's cell is the one of its
 * operation record, found by name or by a rendering in the `mcp` channel only
 * (an external connection takes renderings only from the record's `mcp`
 * tools); a plugin tool's cell is `entities:<action>`. The channel does not
 * evaluate a parameter pointing at another project: the pin is a default, not
 * a boundary. {@link profileAdmits}, {@link mcpServerSetForProfile} and
 * {@link mcpChannelProfilesFor} answer on those cells; the class view above
 * ({@link ProfileDefinition.operationClasses}) is no longer read by the `mcp`
 * channel.
 */

import type { ChatContextType } from '../../shared/entities.js';
import { connectionProfile, connectionToolPresent } from '../access/connection.js';
import type { ConnectionAccessContext } from '../access/connection.js';
import { hostSubjectRegistry } from '../project-types/capabilities.js';
import { contextTypeRowOf, projectContextTypeRows } from '../services/context-types/registry.js';
import type { RowCells } from '../services/context-types/row.js';
import { CATALOG } from './catalog.js';
import type { OperationAction, OperationDeclaration } from './catalog.js';
import type { OperationCell } from './operation-cells.js';

/**
 * The class a turn profile filters on — the gating vocabulary of the
 * context-type rows' `Klasy operacji` column.
 *
 * 2.2.8 (M43 `l3route0`, L3 `g8adono9`): the operation record no longer
 * carries a class (`klasa` is gone); it carries the cell `przedmiot:dzialanie`.
 * Until the turn gating moves to cells, the class is DERIVED from the cell by
 * {@link operationClassOf} — a temporary adapter that keeps every profile's
 * tool set as it was. A plugin's tool keeps its own `operationClass`
 * (`read` | `write`, see `profile-gate.ts`).
 */
export type OperationClass = 'read' | 'write' | 'plan' | 'brief' | 'transagent' | 'runs' | 'peer';

/**
 * 2.2.8 — the class-to-cell table of the brief (§4.1), read backwards:
 *
 * | cell | class |
 * |---|---|
 * | `*:read` | `read` |
 * | `plans:write` | `plan` |
 * | `briefs:write` | `brief` |
 * | `consultations:dispatch` | `peer` |
 * | `threads:dispatch` | `transagent` |
 * | `remote-runs:dispatch`, `workflow:dispatch`, `workflow-runs:dispatch` | `runs` |
 * | any other write or dispatch | `write` |
 *
 * TEMPORARY: the turn gating is unchanged until it filters on cells; this is
 * the only place the old class is spelled from a record.
 */
export function classOfCell(przedmiot: string | undefined, dzialanie: OperationAction): OperationClass {
  if (dzialanie === 'read') return 'read';
  if (dzialanie === 'write') {
    if (przedmiot === 'plans') return 'plan';
    if (przedmiot === 'briefs') return 'brief';
    return 'write';
  }
  switch (przedmiot) {
    case 'consultations':
      return 'peer';
    case 'threads':
      return 'transagent';
    case 'remote-runs':
    case 'workflow':
    case 'workflow-runs':
      return 'runs';
    default:
      return 'write';
  }
}

/**
 * 2.2.8 — the class of a catalog row, derived from its cell
 * ({@link classOfCell}). `undefined` for a row without `dzialanie`: such a row
 * has no cell, and the gate treats it as a host tool without a record — and
 * for no row at all.
 */
export function operationClassOf(
  op: Pick<OperationDeclaration, 'przedmiot' | 'dzialanie'> | undefined,
): OperationClass | undefined {
  const dzialanie = op?.dzialanie;
  if (dzialanie === undefined) return undefined;
  return classOfCell(op?.przedmiot, dzialanie);
}

/**
 * Which built-in MCP servers a profile mounts.
 *
 * 2.2.8 (M12 `ecawzsbr`): the set an EXTERNAL connection mounts, derived from
 * the profile's cells ({@link mcpServerSetForProfile}): a member is `true`
 * when at least one operation the `mcp` channel renders on that server passes
 * the profile. The turn no longer reads this set — it filters every tool by
 * its cell (`services/turn-mcp-servers.ts`). The declared columns of
 * {@link ProfileDefinition} with the same names are not inputs here.
 *
 * 2.1.88 (M45 `iqiwak31`, M21 `m21ctxreg`): which servers of the plugin pool a
 * profile takes is NOT a member here. 2.2.8 (M44 `7q3ny9bb`): rows name no
 * servers; a turn filters every pool tool by its cell, and the external
 * surface takes the whole pool and gates it per operation.
 */
export interface McpServerSet {
  planTools: boolean;
  briefTools: boolean;
  c4sTools: boolean;
  /**
   * 2.1.18 (M44 `3f5ej79s`, M23 `jbcb06l2`) — `transagent-tools` (`runTransagent`).
   * DECLARED per profile, never derived from the `transagent` class: only `chat` names
   * it. `patch` admits every class `chat` does (its `mcp`-channel rendering
   * degenerates to `chat`) and still does not get it — a patch thread neither
   * orchestrates nor lists — and a new context type does not inherit it even by
   * declaring "the full `chat` set". The per-thread half of the rule
   * (`parent_thread_id IS NULL`) is applied by the turn builder on top.
   */
  transagentTools: boolean;
  /**
   * 2.1.64 (M44 `3f5ej79s`, M55 `7bo43wak`) — `run-tools` (`run_remote`,
   * `get_run`, `cancel_run`: ordering, reading and cancelling a Run on a runner
   * host). DECLARED per profile under the same rule as `transagentTools`: only
   * `chat` names it — `patch` admits the `runs` class and still does not get it,
   * and a new context type does not inherit it, not even by declaring "the full
   * `chat` set". The per-thread half (`parent_thread_id IS NULL`) is applied by
   * the turn builder on top. Plan mode does not touch it: the plan-mode posture
   * gates built-ins only, never MCP.
   */
  runTools: boolean;
  /**
   * 2.1.9 (M52 `hdkx97wq`, M44 `3f5ej79s`) — `spec-skill-tools`, the write channel
   * of the project's own skill packages (`update_skill_file`). DECLARED per
   * profile, never derived from `write`: a new context type does not inherit it
   * by admitting writes — it gets it only by an explicit `true` in its row.
   */
  specSkillTools: boolean;
}

export interface ProfileDefinition {
  /**
   * 2.2.8 (M12 `ecawzsbr`, M77 `nwxg2305`) — the CONNECTION profile of the
   * value: the `self` cells of its context-type row with the base cells merged
   * in (`skills:read`, `projects:read`, `host:read`), the row's `except`, and
   * no `others` — the external channel never evaluates a cell toward another
   * project. Read lazily from the registry row, so the registry stays the one
   * place the cells are written.
   */
  readonly cells: RowCells;
  /**
   * The operation classes this profile admits — the class view of the turn
   * era, kept for the class gate (`toolAdmittedByProfile`). 2.2.8: the `mcp`
   * channel does not read it; it gates on {@link cells}.
   */
  readonly operationClasses: ReadonlySet<OperationClass>;
  /**
   * 2.1.9 (M44 `3f5ej79s`) — whether the turn mounts `spec-skill-tools`. An
   * explicit column rather than a derivation from the admitted classes: the
   * read server (`skill-tools`) is inherited by every type unconditionally, the
   * write server by none — `chat`, `patch` and `codebase_chat` name it (2.1.151:
   * `code_reader` no longer does), `pages_reader` (2.1.176, formerly `ask`: a
   * consultation answers, it does not write the project) does not.
   */
  readonly specSkillTools: boolean;
  /**
   * 2.1.18 (M44 `3f5ej79s`) — whether the turn mounts `transagent-tools`. Declared,
   * not derived from the `transagent` class (see `McpServerSet.transagentTools`): `chat`
   * only (2.1.151, M62 `m62ctxreg`: `code_reader` lost it). Orchestration belongs
   * to a top-level `chat` thread alone.
   */
  readonly transagentTools: boolean;
  /**
   * 2.1.64 (M44 `3f5ej79s`, M55 `7bo43wak`) — whether the turn mounts `run-tools`.
   * Declared, not derived (see `McpServerSet.runTools`): `chat` only. A Run
   * orders work on another machine and pushes the plan file, so it belongs to
   * the top-level `chat` thread alone.
   */
  readonly runTools: boolean;
}

/**
 * Every class of the host catalog, in the order of M43 `l3route0`. The single
 * runtime copy of the {@link OperationClass} vocabulary: other lists of "all
 * classes" derive from {@link KNOWN_OPERATION_CLASSES} rather than repeat it.
 */
const ALL_CLASSES: readonly OperationClass[] = ['read', 'write', 'plan', 'brief', 'transagent', 'runs', 'peer'];

/**
 * `chat` and `patch` admit every class EXCEPT `brief`: the built-in chat agent
 * applies patches, it never files them, and brief authoring is its own context.
 * Both `transagent` and `runs` are in: whether the turn actually gets
 * `transagent-tools` or `run-tools` is the declared server columns' decision.
 */
const CHAT_CLASSES: readonly OperationClass[] = ALL_CLASSES.filter((c) => c !== 'brief');

/**
 * One registry profile: its declared columns plus {@link ProfileDefinition.cells},
 * the connection profile of the value's row, built on first read (the registry
 * module is not touched while this one initialises).
 */
function profileOf(value: ChatContextType, declared: Omit<ProfileDefinition, 'cells'>): ProfileDefinition {
  let cells: RowCells | undefined;
  return {
    ...declared,
    get cells(): RowCells {
      if (cells === undefined) {
        const row = contextTypeRowOf(value);
        if (!row) throw new Error(`profile '${value}' has no row in the context-type registry`);
        cells = connectionProfile(row);
      }
      return cells;
    },
  };
}

export const PROFILES: Record<ChatContextType, ProfileDefinition> = {
  chat: profileOf('chat', {
    operationClasses: new Set(CHAT_CLASSES),
    specSkillTools: true,
    transagentTools: true,
    runTools: true,
  }),
  // 2.1.151 (M74 `t6h0l0p3`): `codebase_chat` replaces the retired value `brief`.
  // `Klasy operacji: read, write, brief, peer` — `write` admits `update_skill_file`
  // (`+ spec-skill-tools`), `brief` the brief operations, `peer` the consultation
  // (`c4s-tools`). It founds no bankas (`transagent-tools` is not in the row) and
  // orders no Runs. A peer turn narrows the classes to {`read`, `plan`, `brief`}.
  codebase_chat: profileOf('codebase_chat', {
    operationClasses: new Set<OperationClass>(['read', 'write', 'brief', 'peer']),
    specSkillTools: true,
    transagentTools: false,
    runTools: false,
  }),
  patch: profileOf('patch', {
    operationClasses: new Set(CHAT_CLASSES),
    specSkillTools: true,
    transagentTools: false,
    runTools: false,
  }),
  // 2.1.176 (M44 `3f5ej79s`): `pages_reader` replaces the retired value `ask`.
  pages_reader: profileOf('pages_reader', {
    // A consulted peer reads (2.2.18, M02 `6exnmup9`: it leaves no plan either).
    // It cannot mutate the spec, and it cannot consult onward (`peer`), delegate (`transagent`) or order Runs
    // and workflow runs (`runs`) — the recursion
    // guard is a property of the profile, so no channel can route around it.
    // 2.1.78 (M44) — `read` here also admits the tools of base-layer plugin
    // servers DECLARED `operationClass: 'read'` (`get_range`, `get_overview`,
    // `audit_ui_kit_components`), in every
    // channel; undeclared and project-local plugin tools are `write`.
    operationClasses: new Set<OperationClass>(['read']),
    specSkillTools: false,
    transagentTools: false,
    runTools: false,
  }),
  // 2.1.89 (M62 `m62ctxreg`): `Klasy operacji: read` — the code reader only reads.
  // 2.1.96 (M62 `m62ctxreg`): `read, write` and `+ spec-skill-tools` — it may write
  // the project's own skill packages; it still writes no code. A peer turn loses
  // the write through the turn's consultation-turn modifier (2.2.8, M44 `sf7rtxwi`).
  // 2.1.121 (M62 `m62ctxreg`): `read, write, turn` and `+ transagent-tools` — a
  // change in the code only ends in a brief banka (`runTransagent`). A peer turn
  // loses `turn` through the same gate, so a consultation founds no banka.
  // (2.1.198: `turn` is split into `transagent` and `runs`; the row admits neither.)
  // 2.1.151 (M62 `m62ctxreg`): `read` only — the light value of workflow nodes. No
  // `spec-skill-tools`, no `transagent-tools`; skills, briefs and the code chat
  // moved to `codebase_chat` (M74).
  code_reader: profileOf('code_reader', {
    operationClasses: new Set<OperationClass>(['read']),
    specSkillTools: false,
    transagentTools: false,
    runTools: false,
  }),
  // 2.1.103 (M65 `pj3hrslu`): `Klasy operacji: read` — a node thread reads the
  // specification. 2.1.122 (M65 `zz8f1kjj`): the code is written by every node of
  // this type (builder, fixer), with the code-write tools; no rule names one role.
  // 2.1.134 (M65 `pj3hrslu`, `g6kq8zug`): `read, write, brief` — `write` admits the
  // code-write tools by the class of their records, `brief` admits `create_patch`
  // and `mark_brief_implemented`; the command tools have no record and pass as
  // tools without one (M44 `3f5ej79s`).
  brief_implementation: profileOf('brief_implementation', {
    operationClasses: new Set<OperationClass>(['read', 'write', 'brief']),
    specSkillTools: false,
    transagentTools: false,
    runTools: false,
  }),
  // 2.1.129 (M70 `spsrlmu3`): `Klasy operacji: read, write` — the read and the
  // write of the project's workflow description; no other server of the row.
  workflow_editor: profileOf('workflow_editor', {
    operationClasses: new Set<OperationClass>(['read', 'write']),
    specSkillTools: false,
    transagentTools: false,
    runTools: false,
  }),
};

/** An external connection that names no profile gets this one. */
export const DEFAULT_PROFILE: ChatContextType = 'chat';

// ── the connection profile over cells (2.2.8, M12 `ecawzsbr`, M77 `nwxg2305`) ──

/**
 * Where a connection's profile is evaluated: the connection's project (its id
 * and its Capability Model). Absent fields — a rig, or a question asked about
 * the profile alone — mean no project id and every subject.
 */
export interface ConnectionScope {
  readonly id?: string;
  readonly capabilities?: { has(name: string): boolean };
}

/**
 * The source of the connection form of the evaluation: the project's
 * Capability Model with the subjects every type has, or every subject when no
 * model is given. The relation is never read: the channel does not evaluate
 * another project.
 */
export function connectionSource(scope: ConnectionScope = {}): ConnectionAccessContext['source'] {
  const caps = scope.capabilities;
  const everyType = caps === undefined ? null : new Set<string>(hostSubjectRegistry().inEveryType());
  const has = (name: string): boolean => caps === undefined || caps.has(name) || everyType!.has(name);
  // The evaluation reads `capabilities.has` only.
  const capabilities = { has } as unknown as ReadonlySet<string>;
  return { id: scope.id ?? '', capabilities, others: {} };
}

/** The cell of a host catalog row; `undefined` for a plugin row or a row without `przedmiot` / `dzialanie`. */
function hostRowCell(op: OperationDeclaration): OperationCell | undefined {
  if (op.contributedBy === 'plugin') return undefined;
  if (op.przedmiot === undefined || op.dzialanie === undefined) return undefined;
  return { przedmiot: op.przedmiot, dzialanie: op.dzialanie, cele: op.cele ?? [], towarzyszy: op.towarzyszy ?? null };
}

/**
 * The cell of `op` as the `mcp` channel counts it. A companion whose dispatch
 * the channel does not carry (`channels.mcp` is `n/a` — `spawn_child_turn`
 * for `list_plans`) stands on its own cell: a dispatch no connection can make
 * cannot be the condition of a read the channel renders (M12 `ecawzsbr`: the
 * plan reads stay in `pages_reader`).
 */
function mcpChannelCell(cell: OperationCell): OperationCell {
  if (cell.towarzyszy === null) return cell;
  const dispatch = CATALOG.get(cell.towarzyszy);
  return dispatch && dispatch.channels.mcp.kind === 'na' ? { ...cell, towarzyszy: null } : cell;
}

/**
 * The operation records as the `mcp` channel counts them: every host catalog
 * row with its cell ({@link mcpChannelCell}). A row without a cell is left
 * out, so its tool fails closed.
 */
export function mcpChannelOperationCells(): Readonly<Record<string, OperationCell>> {
  const out: Record<string, OperationCell> = {};
  for (const op of CATALOG.list()) {
    const cell = hostRowCell(op);
    if (cell) out[op.name] = mcpChannelCell(cell);
  }
  return out;
}

/**
 * Does this profile admit the operation on an external connection? The
 * operation's cell (its record's `przedmiot` + `dzialanie`) passes the
 * profile's {@link ProfileDefinition.cells} — `self` with the base cells,
 * minus `except` — and the Capability Model of `scope` (default: every
 * subject), without any turn modifier. A target parameter pointing at another
 * project is not evaluated. A row without a cell (no `przedmiot` /
 * `dzialanie`, or a plugin's row) fails closed.
 */
export function profileAdmits(profile: ChatContextType, op: OperationDeclaration, scope: ConnectionScope = {}): boolean {
  const own = hostRowCell(op);
  if (!own) return false;
  const cells = { ...mcpChannelOperationCells(), [op.name]: mcpChannelCell(own) };
  return connectionToolPresent(op.name, { source: connectionSource(scope), profile: PROFILES[profile].cells, cells });
}

/** The host server behind each member of {@link McpServerSet}. */
const SERVER_SET_MEMBERS: ReadonlyArray<readonly [keyof McpServerSet, string]> = [
  ['planTools', 'plan-tools'],
  ['briefTools', 'brief-tools'],
  ['c4sTools', 'c4s-tools'],
  ['transagentTools', 'transagent-tools'],
  ['runTools', 'run-tools'],
  ['specSkillTools', 'spec-skill-tools'],
];

/**
 * 2.2.8 (M12 `ecawzsbr`, M44 `7q3ny9bb`) — the host servers an external
 * connection of this profile mounts: a server is mounted when at least one
 * operation the `mcp` channel renders on it ({@link OperationDeclaration.renderings}
 * `mcp`) is admitted by the profile's cells ({@link profileAdmits}). A server
 * the channel renders no operation on (`brief-tools`, `transagent-tools`,
 * `run-tools`, `spec-skill-tools`) is never mounted; the per-tool gate then
 * narrows the mounted ones.
 */
export function mcpServerSetForProfile(profile: ChatContextType, scope: ConnectionScope = {}): McpServerSet {
  const ops = CATALOG.list();
  const mounted = (server: string): boolean =>
    ops.some((op) => (op.renderings?.mcp ?? []).some((r) => r.startsWith(`${server}.`)) && profileAdmits(profile, op, scope));
  const set = {} as Record<keyof McpServerSet, boolean>;
  for (const [member, server] of SERVER_SET_MEMBERS) set[member] = mounted(server);
  return set;
}

/** Exported for the completeness test — every declared class must be reachable from some profile. */
export const KNOWN_OPERATION_CLASSES = ALL_CLASSES;

/**
 * The profile names, at runtime.
 *
 * Derived from `PROFILES` rather than written out again. `ChatContextType` is a
 * type and cannot be enumerated at runtime, which is what made a hand-kept
 * second list tempting.
 *
 * 2.1.26: the external MCP mount no longer validates `?profile=` against this —
 * its table is closed ({@link MCP_CHANNEL_PROFILES}), so a profile added to the
 * registry is NOT nameable on that wire until the table gains its row.
 */
export const KNOWN_PROFILES = Object.keys(PROFILES) as readonly ChatContextType[];

/**
 * 2.1.26 (M12 `ecawzsbr`) — the profile table of the `mcp` channel, CLOSED.
 *
 * Three rows (2.1.151: `codebase_chat` is not one of them — the code chat lives
 * only in a code project, and this module requires `pages`), written out literally rather than derived from {@link PROFILES} or
 * {@link KNOWN_PROFILES}: this table is not a mirror of the registry. A value the
 * registry knows and this table does not gets NO default branch — the external
 * mount refuses a connection naming it before exposing any catalog. Closing the
 * other way, a silent fallback to the widest profile, would make the gate open
 * itself on the day someone adds a fourth value, which is exactly the day it has
 * to hold.
 *
 * Each row names the registry profile whose operation set the channel renders
 * for it. `patch` renders `chat`'s: inside the app the two differ only in the
 * prompt layer (the `<current_patch>` identity block and the type's domain
 * rules) and in the orchestration of delegated turns, and this channel has
 * neither — no prompt of ours, and no operation delegating a turn in a delegated
 * thread in any profile (M12 `ecawzsbr`, 2.1.193). A profile that does
 * not differ by its operation set once the prompt pipeline is gone is not a
 * separate profile here.
 */
export const MCP_CHANNEL_PROFILES = {
  chat: 'chat',
  // 2.1.176 (M44 `3f5ej79s`): the row of the retired value `ask` is now named by
  // its successor `pages_reader`, without an alias.
  pages_reader: 'pages_reader',
  patch: 'chat',
} as const satisfies Readonly<Record<string, ChatContextType>>;

/** A profile name the `mcp` channel accepts — a row of {@link MCP_CHANNEL_PROFILES}. */
export type McpChannelProfile = keyof typeof MCP_CHANNEL_PROFILES;

/** The accepted names, in the table's order. */
export const MCP_CHANNEL_PROFILE_NAMES = Object.keys(MCP_CHANNEL_PROFILES) as readonly McpChannelProfile[];

/**
 * 2.1.77 (M12 `ikg2bklu`) — the `mcp` table of ONE project. 2.1.121: three
 * profiles (`chat`, `ask`, `patch`; 2.1.176: `ask` is `pages_reader`); 2.1.151 (M12 `ecawzsbr`): `codebase_chat`
 * is never one of them. A connection
 * naming a profile outside this list is refused at set-up, before any catalog
 * is exposed — the project's registry does not know the value.
 *
 * 2.2.8 (M44 `tug9fzdn`, M12 `ecawzsbr`): a row of the closed table is in the
 * project's table when the value's own context-type row is in the project's
 * registry — its `Wymaga` (the module's requirements and its own) is met by
 * the Capability Model. A value requiring a subject the project lacks does not
 * exist there, so a connection naming it is refused like an unknown profile.
 */
export function mcpChannelProfilesFor(capabilities: { has(name: string): boolean }): readonly McpChannelProfile[] {
  const values = new Set<string>(projectContextTypeRows(capabilities).map((row) => row.value));
  return MCP_CHANNEL_PROFILE_NAMES.filter((p) => values.has(p));
}

/** Is `value` a row of the closed `mcp` table? Registry membership alone is not enough. */
export function isMcpChannelProfile(value: string): value is McpChannelProfile {
  return Object.prototype.hasOwnProperty.call(MCP_CHANNEL_PROFILES, value);
}

/**
 * The registry profile whose operation set the `mcp` channel renders for this
 * connection profile (`patch` → `chat`). A value outside the closed table is a
 * programming error here — the mount rejects it at connection set-up — so this
 * throws rather than defaulting.
 */
export function mcpRenderingProfile(profile: ChatContextType): ChatContextType {
  if (!isMcpChannelProfile(profile)) {
    throw new Error(`profile '${profile}' has no rendering in the mcp channel`);
  }
  return MCP_CHANNEL_PROFILES[profile];
}
