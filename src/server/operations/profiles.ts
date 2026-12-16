/**
 * L3 — the context profile registry.
 *
 * A profile is the **only hard gate** on which operations a caller can reach.
 * The word "hard" is the contract: an operation outside the profile does not
 * appear in `tools/list` and cannot be invoked by name (the caller gets "unknown
 * tool"). It is a gate, not a sentence in a prompt asking the model not to.
 *
 * A profile is fixed when the connection/thread is established and is IMMUTABLE
 * for its whole life. An external connection that names no profile gets `chat` —
 * the same definition the internal channel renders.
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
 * | `pages_reader` | TRIM to the common reads, plans with their writes and `describe_entity_type` — a peer may leave a plan, it may not mutate the spec |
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
 */

import type { ChatContextType } from '../../shared/entities.js';
import type { OperationClass, OperationDeclaration } from './catalog.js';

/**
 * Which built-in MCP servers a profile mounts.
 *
 * Three of the members are DERIVED from `operationClasses` below — they are
 * the coarse, server-level shadow of the real per-operation gate, kept because
 * the turn dispatcher still assembles servers rather than tools.
 * `specSkillTools` (2.1.9) is declared rather than derived: whether a type may
 * write the project's skill packages is a row of the context-type registry, not
 * a consequence of it admitting writes. `transagentTools` (2.1.18) is declared
 * for the same reason: `patch` admits the `transagent` class and still does not mount it.
 *
 * 2.1.88 (M45 `iqiwak31`, M21 `m21ctxreg`): which servers of the plugin pool a
 * profile takes is NOT a member here any more. There is no fixed whitelist of
 * the brief parent's MCP servers: both channels read the row's `Serwery` column
 * (`services/turn-mcp-servers.ts` → `poolSelector`).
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
  /** The operation classes this profile admits. Everything else is unreachable. */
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

export const PROFILES: Record<ChatContextType, ProfileDefinition> = {
  chat: {
    operationClasses: new Set(CHAT_CLASSES),
    specSkillTools: true,
    transagentTools: true,
    runTools: true,
  },
  // 2.1.151 (M74 `t6h0l0p3`): `codebase_chat` replaces the retired value `brief`.
  // `Klasy operacji: read, write, brief, peer` — `write` admits `update_skill_file`
  // (`+ spec-skill-tools`), `brief` the brief operations, `peer` the consultation
  // (`c4s-tools`). It founds no bankas (`transagent-tools` is not in the row) and
  // orders no Runs. A peer turn narrows the classes to {`read`, `plan`, `brief`}.
  codebase_chat: {
    operationClasses: new Set<OperationClass>(['read', 'write', 'brief', 'peer']),
    specSkillTools: true,
    transagentTools: false,
    runTools: false,
  },
  patch: {
    operationClasses: new Set(CHAT_CLASSES),
    specSkillTools: true,
    transagentTools: false,
    runTools: false,
  },
  // 2.1.176 (M44 `3f5ej79s`): `pages_reader` replaces the retired value `ask`.
  pages_reader: {
    // A consulted peer reads and may leave a plan. It cannot mutate the spec, and
    // it cannot consult onward (`peer`), delegate (`transagent`) or order Runs
    // and workflow runs (`runs`) — the recursion
    // guard is a property of the profile, so no channel can route around it.
    // 2.1.78 (M44) — `read` here also admits the tools of base-layer plugin
    // servers DECLARED `operationClass: 'read'` (`get_range`, `get_overview`,
    // `audit_ui_kit_components`), in every
    // channel; undeclared and project-local plugin tools are `write`.
    operationClasses: new Set<OperationClass>(['read', 'plan']),
    specSkillTools: false,
    transagentTools: false,
    runTools: false,
  },
  // 2.1.89 (M62 `m62ctxreg`): `Klasy operacji: read` — the code reader only reads.
  // 2.1.96 (M62 `m62ctxreg`): `read, write` and `+ spec-skill-tools` — it may write
  // the project's own skill packages; it still writes no code. A peer turn loses
  // the write through the turn's profile gate (`turnOperationClasses`).
  // 2.1.121 (M62 `m62ctxreg`): `read, write, turn` and `+ transagent-tools` — a
  // change in the code only ends in a brief banka (`runTransagent`). A peer turn
  // loses `turn` through the same gate, so a consultation founds no banka.
  // (2.1.198: `turn` is split into `transagent` and `runs`; the row admits neither.)
  // 2.1.151 (M62 `m62ctxreg`): `read` only — the light value of workflow nodes. No
  // `spec-skill-tools`, no `transagent-tools`; skills, briefs and the code chat
  // moved to `codebase_chat` (M74).
  code_reader: {
    operationClasses: new Set<OperationClass>(['read']),
    specSkillTools: false,
    transagentTools: false,
    runTools: false,
  },
  // 2.1.103 (M65 `pj3hrslu`): `Klasy operacji: read` — a node thread reads the
  // specification. 2.1.122 (M65 `zz8f1kjj`): the code is written by every node of
  // this type (builder, fixer), with the code-write tools; no rule names one role.
  // 2.1.134 (M65 `pj3hrslu`, `g6kq8zug`): `read, write, brief` — `write` admits the
  // code-write tools by the class of their records, `brief` admits `create_patch`
  // and `mark_brief_implemented`; the command tools have no record and pass as
  // tools without one (M44 `3f5ej79s`).
  brief_implementation: {
    operationClasses: new Set<OperationClass>(['read', 'write', 'brief']),
    specSkillTools: false,
    transagentTools: false,
    runTools: false,
  },
  // 2.1.129 (M70 `spsrlmu3`): `Klasy operacji: read, write` — the read and the
  // write of the project's workflow description; no other server of the row.
  workflow_editor: {
    operationClasses: new Set<OperationClass>(['read', 'write']),
    specSkillTools: false,
    transagentTools: false,
    runTools: false,
  },
};

/** An external connection that names no profile gets this one. */
export const DEFAULT_PROFILE: ChatContextType = 'chat';

/**
 * Does this profile admit the operation? The single predicate every gate uses.
 *
 * 2.1.198 (M44 `3f5ej79s`): a row without `klasa` is treated as no record —
 * no effective class, let through (the gap is reported by the catalog audit as
 * `missing-klasa`, never turned into `write` here).
 */
export function profileAdmits(profile: ChatContextType, op: OperationDeclaration): boolean {
  if (op.opClass === undefined) return true;
  return PROFILES[profile].operationClasses.has(op.opClass);
}

/**
 * The coarse server-level shadow of the gate, for the turn dispatcher.
 *
 * Derived so the two cannot drift: widening a profile's classes widens the
 * mounted servers in the same edit. The declared members pass through — see
 * the note on {@link McpServerSet}.
 */
export function mcpServerSetForProfile(profile: ChatContextType): McpServerSet {
  const { operationClasses } = PROFILES[profile];
  return {
    planTools: operationClasses.has('plan'),
    briefTools: operationClasses.has('brief'),
    c4sTools: operationClasses.has('peer'),
    // Declared, not derived — see `McpServerSet.transagentTools`.
    transagentTools: PROFILES[profile].transagentTools,
    // Declared, not derived — see `McpServerSet.runTools`.
    runTools: PROFILES[profile].runTools,
    // Declared, not derived — see `McpServerSet.specSkillTools`.
    specSkillTools: PROFILES[profile].specSkillTools,
  };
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
 * 2.1.77 (M12 `ikg2bklu`) — the capability each row of the `mcp` table requires.
 * 2.1.121 (M36 `ff7ootuy`): `patch` renders the turn of M23, whose artifact entry
 * is gated by `pages` — the capability M12 itself requires.
 */
const MCP_CHANNEL_PROFILE_REQUIRES: Readonly<Record<McpChannelProfile, readonly string[]>> = {
  chat: [],
  pages_reader: [],
  patch: ['pages'],
};

/**
 * 2.1.77 (M12 `ikg2bklu`) — the `mcp` table of ONE project. 2.1.121: three
 * profiles (`chat`, `ask`, `patch`; 2.1.176: `ask` is `pages_reader`); 2.1.151 (M12 `ecawzsbr`): `codebase_chat`
 * is never one of them. A connection
 * naming a profile outside this list is refused at set-up, before any catalog
 * is exposed — the project's registry does not know the value.
 */
export function mcpChannelProfilesFor(capabilities: { has(name: string): boolean }): readonly McpChannelProfile[] {
  return MCP_CHANNEL_PROFILE_NAMES.filter((p) => MCP_CHANNEL_PROFILE_REQUIRES[p].every((c) => capabilities.has(c)));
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
