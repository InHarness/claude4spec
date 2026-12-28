import type { ToolGroup } from '@inharness-ai/agent-adapters';
import type { Annotation, Brief, ChatContextType, Plan } from '../../../shared/entities.js';
import type { Root } from '../../../shared/types.js';
import type { RootKind } from '../../../shared/root-kinds.js';
import type { ProjectPluginHost } from '../../core/plugin-host/types.js';
import type { ToolCell } from '../../operations/profile-gate.js';
import type { PatchDetail } from '../patch.js';
import type { BindingSkill } from '../skill-registry.js';

/*
 * M48 — System Prompt Composition: the shapes the composer and the contributing
 * modules share. Moved here from `chat-context.ts` in 0.2.97 together with the
 * blocks themselves; `chat-context.ts` re-exports the input types, because its
 * consumers have always named them from there.
 */

/**
 * 0.1.58: a workspace peer the agent may consult via `c4s-tools.ask`.
 *
 * 2.1.0 — a peer is addressed by its registry `id` alone: the readable,
 * workspace-unique id that `ask({ project })` resolves. `name`/`description`
 * are labels from the peer's own `config.json`. No directory — a path is not an
 * address and never reaches the agent.
 */
export interface PeerProject {
  /** Registry id — the address `ask({ project })` resolves. */
  id: string;
  /** Display name from the peer's own `config.json`. A label, never an address. */
  name?: string;
  description?: string;
  /**
   * 2.1.77 (M31 `qtqqqwfp`, `gofah0an`): the peer's project-type slug, from the
   * copy of the type in the peer's registry record (never from reading its
   * `config.json` here) — written verbatim, known slug or not. Renders `type="…"`;
   * it addresses nothing. Replaces the 2.1.9 `skill="exposed"` marker.
   */
  type?: string;
}

/**
 * 0.2.50: one mounted MCP server as the prompt sees it — the name it is mounted
 * under, and the tools it declares, AFTER the gate of the value row's cells and
 * the turn modifiers (M44 `317cwhlj`, `sf7rtxwi`).
 *
 * `tools` is optional for the same reason `McpServerFactory.tools` is: a server
 * built against the pre-0.2.13 contract declares nothing, and the honest
 * rendering of that is the server's bare name rather than a guess.
 */
export interface McpInventoryEntry {
  name: string;
  tools?: readonly string[];
  /**
   * Whether this server came from a PLUGIN rather than the host. The prompt does
   * not render it; `planModeMutatingTools` classifies with it, because a catalog
   * row is a statement about the surface it was declared on and `CATALOG` is
   * keyed by bare tool name. See `toolAdmittedByProfile`, which draws the same
   * distinction for the same reason.
   */
  plugin?: boolean;
  /**
   * 2.1.79 (M44) — the plugin server came from a project-local overlay, whose
   * declared classes are not trusted. Meaningful only with `plugin`.
   */
  overlay?: boolean;
  /**
   * 2.2.8 (brief §3.2) — the cell of each tool of this server, keyed by bare
   * tool name, as the turn's cell filter computed it (`turnToolCell`,
   * `operations/profile-gate.ts`): a plugin tool's `entities:<action>`, a host
   * tool's record cell. Carried, not recomputed: the plan-mode list reads a
   * plugin tool's action from here, so the prompt cannot classify a tool
   * differently from the filter. A plugin tool absent from it counts as
   * `entities:write`.
   */
  toolCells?: Readonly<Record<string, ToolCell>>;
}

/**
 * One row of `<available_skills>` (template `szablon-available-skills`): a listing
 * position of the M37 resolver. `origin` is the `source` of the winning entry —
 * always present on rows from the resolver; optional here only for hand-rolled
 * inputs. `project` is rendered only beside `origin: 'project-exposed'`.
 */
export interface AvailableSkillEntry {
  slug: string;
  description: string;
  origin?: 'user' | 'plugin' | 'project-rooted' | 'project-exposed' | 'host';
  project?: string;
}

/**
 * 2.1.9 (M52, template `szablon-current-skill`): an open file of the `skills`
 * root — the package `slug` (its directory) and the `file` path inside the
 * package. `shadowedBy` is set when the slug resolves to ANOTHER source's skill
 * (the open package is not what `load_skill_file` returns): the winner's slug
 * and its `source`.
 */
export interface CurrentSkillRef {
  slug: string;
  file: string;
  shadowedBy?: { slug: string; source: string };
}

export interface SystemPromptInput {
  /** M31: per-project host (was the process singleton). */
  host: ProjectPluginHost;
  projectName: string;
  cwd: string;
  /** 0.1.96 multiroot: every configured page root (replaces the single `pagesDir`).
   *  Drives `<project_roots>` (without `configRoots`) and the `<agent_path_scope>` allow-list. */
  roots: Root[];
  /**
   * 2.1.169 (M48 `y4du1cvp`): the project's code roots — the `config.roots[]`
   * entries of kind `sources`, in configuration order. Absent = none.
   * 2.2.26 (M02 `gkdiydfw`): one `<root kind="sources">` each in
   * `<project_roots>`, named by `name` (absent = the id); `<project>` no longer
   * carries a `codeRoots` attribute (M48 `ctuh3exj`).
   */
  codeRoots?: readonly (Pick<Root, 'id' | 'dir'> & { name?: string })[];
  /**
   * 2.2.26 (M02 `gkdiydfw`): every `config.roots[]` entry, in configuration
   * order (kinds `pages` and `sources` interleaved as configured) — the one list
   * `<project_roots>` is rendered from. Absent (hand-rolled rigs) = `roots`
   * followed by `codeRoots`, the only order the two separate lists can give.
   */
  configRoots?: readonly Root[];
  currentPagePath: string | null;
  /** 0.1.96: which root the current page belongs to — the `root="…"` attr on `<current_page>`. */
  currentPageRootId?: string;
  /**
   * 2.1.9 (M02 `cg80qj0e`): the KIND of the root the open file belongs to.
   * `<current_page>` is emitted only for a root of kind `pages`; an open file of
   * another kind gives no `<current_page>` (an open skill file is M52's
   * `<current_skill>`). Absent = `pages` — the hand-rolled rigs carry no kind.
   */
  currentPageRootKind?: RootKind;
  /** 0.2.105: read only to count `total_lines` — no line of it reaches the prompt. */
  currentPageBody: string | null;
  /**
   * 2.1.9 (M52 `9zio901p`): the file of the `skills` root the user has open in
   * this turn, or `null`/absent when none is. Sole source of `<current_skill>`.
   */
  currentSkill?: CurrentSkillRef | null;
  /**
   * 2.1.9 (M52 `6evgp041`): whether the project's `skills` root holds at least
   * one file — the condition of the hit-translation line M52 adds to
   * `<available_skills>`. Absent = no.
   */
  skillsRootHasFiles?: boolean;
  /**
   * 2.1.77 (M19 `wjjr1oc0`, M18 `rxlzqki1`): whether the project has the
   * capability `entities`. `false` ⇒ the module contributions that require it
   * (`<entity_embeds>`, `<tags>`) are not emitted. Absent = present (the
   * hand-rolled rigs carry no capability set).
   */
  entities?: boolean;
  /**
   * 2.1.89 (M48 `j9sxaiqy`): whether the project has the capability `pages`.
   * `false` ⇒ `<discovery_and_impact>` is not emitted in any composition —
   * there is no graph for the discovery rule to walk. Absent = present (the
   * hand-rolled rigs carry no capability set).
   */
  pages?: boolean;
  /**
   * 2.1.77 (M48 `7yqp77g8`, M57 `7ngvgv5z`): the current project's type slug —
   * the `type="…"` attribute of `<project>` and the key of the type entry whose
   * prompt description is the body of the same block (2.2.26). Absent = `spec`
   * (the hand-rolled rigs carry no type).
   */
  projectType?: string;
  annotations?: Annotation[];
  planMode?: boolean;
  currentPlan?: Plan | null;
  /**
   * 0.2.50: the MCP servers actually mounted for this turn, post-gate — the sole
   * source of the `<tooling>` block, and the replacement for the
   * `planToolsAvailable` / `c4sToolsAvailable` flag pair.
   *
   * Those flags existed so the prompt could be kept in step with the mount by
   * hand. They kept two of the servers in step and left the rest to a list of
   * literals that nothing checked, which is how `page-tools` came to be missing
   * from a prompt that instructs the agent to call `update_sections`. There is
   * no longer a second list to keep in step with: this one is derived from the
   * mount itself, and whether a block like `<workspace_projects>` renders is a
   * question about what is in here, not about a flag beside it.
   *
   * Absent (the hand-rolled test rigs) means "no MCP servers", and the block
   * renders with its built-ins alone rather than crashing.
   */
  mcpInventory?: readonly McpInventoryEntry[];
  /** 0.1.58: workspace peers (current project excluded) for the
   *  `<workspace_projects>` discovery block. Gated on `c4s-tools` being mounted. */
  workspaceProjects?: PeerProject[];
  /** 0.1.58: workspace name — the `workspace="…"` attr on `<workspace_projects>`. */
  workspaceName?: string;
  /**
   * 2.1.70 (M55, L16): how many runner-host records (M54) the workspace holds —
   * ALL of them, with no filter on connection status or capabilities. Half of
   * the `<remote_runs>` emission condition (the other half, 2.2.8: the turn's
   * cell `remote-runs:dispatch`, read from `mcpInventory`'s `toolCells`). Absent = 0.
   */
  runnerHostCount?: number;
  /**
   * M37 (2.1.121, `m37attach`): the turn's binding skill, or `null`. Zero or one —
   * NOT a list. Its source is chosen by the row's `Wiążący skill` column (the
   * project's writing style, a host skill, or `—`); the resolver answers it as
   * `bindingSkill`. This is the sole source of the prompt's `<binding_skill>`
   * block, so there is at most one such block in every value of the registry.
   * Before 2.1.121 the field was `writingStyleSkill` and fed
   * `<project_writing_skill>`, which carried the writing style only.
   *
   * It replaces `forcedSkills: {slug,title}[]`, which was a list because forcing
   * was modelled as a property of a SKILL (`injection: 'forced'`) rather than of
   * the writing-style SLOT. Every other skill — the hardcoded contextual ones and
   * the plugin fan-out — rides `availableSkills` alone, and the model opens it via
   * `load_skill_file(<slug>)` if the description warrants it.
   */
  bindingSkill?: BindingSkill | null;
  /**
   * 0.2.36: the skill LISTING — `{ slug, description }` per attached skill, from
   * `SkillResolver.resolveForContext`. Rendered as `<available_skills>`, which is
   * emitted UNCONDITIONALLY in every context type, empty list included.
   *
   * This field replaced no field: before it, the prompt said nothing about skills
   * at all, because their bodies were shipped to the model out of band via
   * `adapter.execute({ skills })`. Now the prompt is the ONLY carrier of the fact
   * that skills exist, and `load_skill_file` is the only carrier of their content.
   *
   * A description is all the model gets to decide with, so it is the whole cost of
   * a skill in the prompt — one line, where it used to be a whole `SKILL.md`.
   */
  availableSkills?: AvailableSkillEntry[];
  /**
   * 0.2.19: body of the `<interaction_context type="…">` block — the domain rules of
   * this thread's interaction type, owned by the genre's module (M21/M23/M11) and
   * supplied by the caller from `CONTEXT_TYPE_REGISTRY[contextType].interactionRules`.
   * Empty/absent is legitimate (`chat`) and yields a self-closing block; the block is
   * never omitted.
   */
  interactionRules?: string;
  /** 0.1.51: config.language — display name; emits `<spec_language>` (chat/patch only, NOT brief). */
  specLanguage?: string;
  /** 0.1.51: config.agent.conversationalLanguage — display name; emits `<conversational_language>` (chat/patch + brief). */
  conversationalLanguage?: string;
  /**
   * 0.1.90: config-level agent FS path scope. `allowedPaths`/`disallowedPaths` are the raw
   * config lists (NOT the resolved/absolute lists) and drive the block's ALLOWED/DISALLOWED
   * lines. 0.1.130: `artifactDenyDirs` (absolute, from the resolver's implicit deny-set) is
   * always non-empty, so the `<agent_path_scope>` block is now emitted in every chat/patch/ask
   * frame (still absent in brief) — it carries the unconditional ALWAYS-DISALLOWED line for
   * the C4S artifact dirs. The block renders cwd + every root dir itself for ALLOWED.
   */
  agentPathScope?: {
    allowedPaths: string[];
    disallowedPaths: string[];
    artifactDenyDirs: string[];
    /** 0.2.13 item 28 — read-allowed, write-denied. See `agent-path-scope.ts`. */
    pageRootDirs: string[];
  };
  /**
   * 0.2.53: whether this turn HAS the built-in filesystem/shell tools — the
   * negation of `agent.disableDirectFilesystemAccess`. Absent defaults to
   * `{ enabled: false }`, which matches the config default (absent field = the
   * flag is on = the built-ins are gone), so a caller that forgets it describes
   * the default posture rather than the permissive one.
   */
  agentFilesystemAccess?: { enabled: boolean };
  /**
   * 2.1.128 (M48 `kaasgyj8`, M05 `tpyeltwu`): the groups the turn's policy
   * KEEPS (`AgentToolPolicy.keepToolGroups`). With `planMode` and
   * `restoredTools` it decides the built-ins the turn may call — the `<builtin>` line of `<tooling>` and the
   * "Available" line of `<claude4spec_plan_mode>`.
   *
   * Absent (the hand-rolled rigs) = every library group, minus the direct
   * filesystem groups when `agentFilesystemAccess` is not enabled — the posture
   * the other fields already describe.
   */
  keepToolGroups?: readonly ToolGroup[];
  /**
   * 2.2.41 (M05 `ucq47pqq`, `lr7b5blv`): the row's restorations
   * (`AgentToolPolicy.restoredTools`) — identifiers brought back from a kept
   * group the file scope hides (`ukrycie`). With `keepToolGroups` and
   * `planMode` they decide the turn's callable built-ins; a restoration of a
   * removed group (`odebranie`) never appears. Required: a caller whose row
   * restores nothing passes `[]`.
   */
  restoredTools: readonly string[];
  /** M21 m05ctxreg: one of the four interaction types — `chat` (default), `brief`, `patch`,
   *  `ask`. Drives the frame, and is echoed verbatim as `<interaction_context type="…">`. */
  contextType?: ChatContextType;
  /** M21: snapshot of the brief attached to this thread (only when contextType='codebase_chat'
   *  with `brief_path` set — M74 `t6h0l0p3`). */
  brief?: Brief | null;
  /** M23: snapshot of the patch attached to this thread (only when contextType='patch'). */
  patch?: PatchDetail | null;
}

/**
 * The five layers the default composition is ordered by. The axis is VOLATILITY
 * plus LOCALITY OF REFERENCE: a block sits next to what it talks about, and the
 * more often its content changes, the further down it goes.
 *
 *   A — the frame.     Which of the interactions this is.
 *   B — this project.  Who you are in it and what exists here: roots, entity types,
 *                      skills, the turn's binding skill.
 *   C — access.        What you can call, and where you may reach.
 *   D — conventions.   How to write, including whatever the active types add.
 *   E — current state. This page, these annotations, this plan, this turn's mode.
 *
 * A layer is a property of a POSITION in a composition, not of a block: the
 * module declaring a block does not know where it will stand (L16).
 */
export type PromptLayer = 'A' | 'B' | 'C' | 'D' | 'E';

/** What every block's `render` receives: the input plus the few derived values. */
export interface PromptContext extends SystemPromptInput {
  contextType: ChatContextType;
  annotations: Annotation[];
  availableSkills: AvailableSkillEntry[];
  mcpInventory: readonly McpInventoryEntry[];
  workspaceProjects: PeerProject[];
  runnerHostCount: number;
  currentPageRootId: string;
  planMode: boolean;
  /**
   * 2.1.128 (M48 `kaasgyj8`, `n7gxj8yo`): the built-ins this turn may call —
   * computed ONCE per turn from `keepToolGroups`, `planMode` and (2.2.41)
   * `restoredTools` — library core + kept groups − removed (`odebranie`) −
   * hidden by the file scope (`ukrycie`) + restored (`przywrócenie`) — and read
   * by both `<tooling>` and `<claude4spec_plan_mode>`, so the two lines cannot
   * disagree.
   */
  callableBuiltins: readonly string[];
  currentPlan: Plan | null;
  bindingSkill: BindingSkill | null;
  brief: Brief | null;
  patch: PatchDetail | null;
}

/**
 * Per-position options a composition may hand a block — how a composition asks
 * for a block's variant without the block knowing which composition asked.
 * Unknown keys are ignored by the block.
 */
export type BlockOptions = Readonly<Record<string, unknown>>;

/**
 * One block of the prompt, as the module that OWNS it declares it (L16): the
 * tag it is named by, and a `render` that returns the block, or `null` when its
 * emission condition does not hold for this turn. The declaration carries no
 * position and no list of compositions — both belong to the composer.
 */
export interface PromptBlock {
  /** The XML tag name — the block's only identifier. */
  name: string;
  render(ctx: PromptContext, options?: BlockOptions): string | null;
}

/** One position of a composition: which block, in which layer, with which options. */
export interface CompositionEntry {
  block: string;
  layer?: PromptLayer;
  options?: BlockOptions;
}

/**
 * How a context type declares its prompt (M44 × M48): `'default'` — the
 * composer's default composition, every block's presence decided by its own
 * emission condition alone — or `own`, a composition the type brings itself.
 */
export type PromptCompositionDecl = 'default' | { own: readonly CompositionEntry[] };
