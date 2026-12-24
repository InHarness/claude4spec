import type { ChatContextType } from '../../shared/entities.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import type { ProjectContext } from '../workspace/project-context.js';
import type { SubagentDefinition } from '@inharness-ai/agent-adapters';
import { composeSystemPrompt } from './system-prompt/compose.js';
import { DEFAULT_COMPOSITION } from './system-prompt/compositions/default.js';
import type { CompositionEntry, PromptCompositionDecl, SystemPromptInput } from './system-prompt/types.js';
import { registerCoreOperations } from '../operations/core-operations.js';
import {
  hostOperationCells,
  overlayServerNamesFor,
  pluginServerNamesFor,
  turnToolCell,
  type ToolCell,
} from '../operations/profile-gate.js';
import { ENTITIES_SUBJECT } from '../../shared/subjects.js';

/**
 * Seed the process-wide catalog, for the same reason `profile-gate` does it at
 * its own module init: on an unseeded catalog this module's answers are WRONG
 * rather than absent. `<claude4spec_plan_mode>` classifies each mounted tool by
 * its `opClass`, and with no rows to read every tool looks alike. Idempotent, so
 * importing it from both places is safe.
 */
registerCoreOperations();
import { DomainError } from './tags.js';
import { artifactKindOfThreadColumn } from './chat-artifacts.js';
import type { ContextTypeShellRow } from '../../shared/context-type-shell.js';
import {
  DEFAULT_SUBAGENT_TURNS,
  resolvePluginSubagents,
  sanitizeSubagentDefinition,
  withTurnBudget,
  type SubagentRunSurface,
  type ToolCellLookup,
} from './plugin-subagents.js';

/* ─────────────────────────── M44: context-type registry ───────────────────────────
 * 2.1.88 — a code map of the rows the owner modules contribute (`context-types/rows/`),
 * keyed by `context_type`. `buildSystemPrompt`/`subagentsFor` (here) and the turn
 * handler (`routes/agent-turn.ts`) only CONSUME it. A new value = one full row at the
 * module that brings it + its entry in the map + the index row (M44 `3f5ej79s`).
 * NOT a SQLite table: the values are code artifacts (MCP servers, chrome, subagents). */

/**
 * 0.2.13 — `McpServerSet` lives in `operations/profiles.ts`; it is the server set
 * of the external `mcp` channel only (2.1.88: the turn assembles its servers from
 * the row's `Serwery` column, see `turn-mcp-servers.ts`).
 */
export type { McpServerSet } from '../operations/profiles.js';
/** 0.2.97 — moved to `system-prompt/types.ts` with the blocks; re-exported from their old address. */
export type { McpInventoryEntry, PeerProject, SystemPromptInput } from './system-prompt/types.js';

/**
 * 2.1.88 (M44 `k3gkrn09`, L15 `6jkqb2h4`) — the registry is the code map of the
 * rows the owner modules contribute (`context-types/rows/`). One row = the L15
 * columns; `ContextTypeEntry` is kept as the old name of the row type.
 */
export type { ContextTypeRow as ContextTypeEntry } from './context-types/row.js';
export { CONTEXT_TYPE_REGISTRY, defaultContextType } from './context-types/registry.js';
import { CONTEXT_TYPE_REGISTRY, projectContextTypeRows } from './context-types/registry.js';
import type { ContextTypeRow } from './context-types/row.js';

/**
 * 0.2.87 (M44): `chat_thread.context_type` has no CHECK, so the database accepts any
 * literal — validation lives HERE, and an unknown value is an application error, never
 * a silent fall-back to `chat` (which would hand a corrupted row the widest toolset).
 * Hydration passes the raw value through; every turn entry point asserts it first.
 */
export function isKnownContextType(raw: string): raw is ChatContextType {
  return Object.prototype.hasOwnProperty.call(CONTEXT_TYPE_REGISTRY, raw);
}

/**
 * 0.2.99 — the enumeration of legal `context_type` values, as data. This registry is
 * its owner; a consumer that takes a context type as a PARAMETER (M37's `list_skills`)
 * cites it from here instead of spelling out its own copy of the union.
 */
export const KNOWN_CONTEXT_TYPES = Object.keys(CONTEXT_TYPE_REGISTRY) as [ChatContextType, ...ChatContextType[]];

/** `"expected one of chat, brief, patch, ask"` — the one wording of a refusal that must list the legal values. */
export function formatLegalContextTypes(): string {
  return `expected one of ${KNOWN_CONTEXT_TYPES.join(', ')}`;
}

export function assertKnownContextType(thread: { id: string; contextType: string }): void {
  if (!isKnownContextType(thread.contextType)) {
    throw new DomainError(
      'INTERNAL',
      `thread ${thread.id} has unknown context_type '${thread.contextType}'; ${formatLegalContextTypes()}`,
    );
  }
}

/**
 * 2.1.88 (M44 `tug9fzdn`) — the context-type registry of ONE project: the rows
 * whose `Wymaga możliwości` together with the contributing module's requirements
 * fit the project's capability set. A value outside it does not exist there.
 */
export function contextTypeRegistryFor(capabilities: {
  has(name: string): boolean;
}): Readonly<Partial<Record<ChatContextType, ContextTypeRow>>> {
  return Object.fromEntries(projectContextTypeRows(capabilities).map((row) => [row.value, row]));
}

/** The context types one project registers, in registry order (see {@link contextTypeRegistryFor}). */
export function contextTypesFor(capabilities: { has(name: string): boolean }): ChatContextType[] {
  return Object.keys(contextTypeRegistryFor(capabilities)) as ChatContextType[];
}

/**
 * 2.1.88 (M53 `64xb1u7b`) — the project's registry rows in the two columns the
 * chat shell branches on: `Wątek` (with the artifact kind whose subject owns
 * that thread column, M36 `m36bind01`, and the row's anchoring) and `Powłoka`.
 * Registry order.
 */
export function contextTypeShellRowsFor(capabilities: { has(name: string): boolean }): ContextTypeShellRow[] {
  return Object.values(contextTypeRegistryFor(capabilities)).map((row) => ({
    value: row!.value,
    thread: row!.threadArtifact
      ? {
          column: row!.threadArtifact,
          artifactKind: artifactKindOfColumn(row!.threadArtifact),
          anchoring: row!.threadAnchoring === 'required' ? ('required' as const) : ('optional' as const),
        }
      : null,
    shell: row!.uiChrome,
  }));
}

/** The artifact kind whose subject's `chat_thread` column is this column (M36 `m36bind01`). */
export function artifactKindOfColumn(column: string): string {
  return artifactKindOfThreadColumn(column);
}

/**
 * 2.1.77 (M44 `1j39ajh8`) — the per-project backstop of a turn: a thread whose
 * context type the project's registry does not hold is refused like an unknown
 * value. `registered` absent (rigs) = every row of the code map.
 */
export function assertRegisteredContextType(
  thread: { id: string; contextType: string },
  registered: readonly ChatContextType[] | undefined,
): void {
  assertKnownContextType(thread);
  if (registered && !registered.includes(thread.contextType as ChatContextType)) {
    throw new DomainError(
      'INTERNAL',
      `thread ${thread.id} has context_type '${thread.contextType}', which this project does not register; expected one of ${registered.join(', ')}`,
    );
  }
}


/* ─────────────────────────── M45: wbudowane subagenty ───────────────────────────
 * Definicje wbudowane, które ten moduł dostarcza; który read-only subagent jest wstrzykiwany do
 * `adapter.execute({ subagents })`, rozstrzyga kolumna `Subagent` wiersza (2.1.88). Subagent przejmuje „bulk" eksploracji w swoim kontekście i
 * oddaje rodzicowi zwięzłe findings (ścieżki / anchory / slugi), zamiast całego zrzutu.
 *
 * Uwaga implementacyjna (drift vs brief): adapter NIE ma pola `mcp` per-subagent — dostęp do MCP
 * nadaje się przez nazwy `mcp__<server>__<tool>` w `tools` (subagent dziedziczy serwery MCP
 * zamontowane dla rodzica, a `tools` jest allow-listą). Read-only i brak zagnieżdżania
 * (Agent/Task) są wymuszone konstrukcją `tools` — zero narzędzi mutujących. */

/**
 * 2.2.18 (M45 `45ftkn3d`, `vof0iiji`) — which of `spec-explore`'s read tools
 * declare `project` in this turn: the page reads when `pages:read` toward
 * others passes presence evaluation, the entity reads when `entities:read`
 * does (M77 `n9aokqj2`). Either one is enough for `spec-explore` to read
 * another project; the decision comes from the turn's cells, whichever
 * project type's modes make the cell pass.
 */
export interface SpecExploreProjectReads {
  pages: boolean;
  entities: boolean;
}

const NO_PROJECT_READS: SpecExploreProjectReads = { pages: false, entities: false };

/** `true` = both halves (rigs and callers that do not split), `false`/absent = none. */
export function specExploreProjectReads(value: boolean | SpecExploreProjectReads | undefined): SpecExploreProjectReads {
  if (value === true) return { pages: true, entities: true };
  if (value === undefined || value === false) return NO_PROJECT_READS;
  return { pages: value.pages === true, entities: value.entities === true };
}

/** The page reads of the allow-list that carry `project` under the rule (M19 `m19mcp00`). */
const SPEC_EXPLORE_PAGE_READS = '`list_pages`, `search_pages`, `get_page_outline`, `get_sections`, `get_page`';
/** The entity reads of the allow-list that carry `project` under the rule (M13 `m13mcp00`). */
const SPEC_EXPLORE_ENTITY_READS = '`get_entities`, `list_entities`, `search_entities`, `describe_entity_type`, `resolve_identity`, `find_references`';

/** English per "English UI/API messages": agent-facing instruction, same register as system prompt. */
/**
 * 2.1.167 (M45 `iqiwak31`, `37ogwcgx`) — when the turn's read tools DECLARE
 * `project` (2.2.8, M43 `r7tzdg5b`, M77 `n9aokqj2`: presence evaluation of the
 * read's cell toward others passes in this turn — `turnSpecExploreProjectReads`,
 * `turn-mcp-servers.ts`) the role also covers reading another project of the
 * workspace through the read tools' `project`, and every address reported from
 * such a read carries that project's `id`. 2.2.18 (M45 `45ftkn3d`): the rule
 * names the half that declares it — page reads (`pages:read`), entity reads
 * (`entities:read`) or both. Without either the prompt is unchanged: the read
 * declarations carry no `project`, so there is nothing to say about it.
 */
const specExploreCrossProjectRules = (reads: SpecExploreProjectReads): string => {
  const both = reads.pages && reads.entities;
  const which = both
    ? 'the read tools take'
    : reads.pages
      ? `the page reads (${SPEC_EXPLORE_PAGE_READS}) take`
      : `the entity reads (${SPEC_EXPLORE_ENTITY_READS}) take`;
  const rest = both
    ? ''
    : reads.pages
      ? ' The entity reads take no `project` here: they read only the current specification.'
      : ' The page reads take no `project` here: they read only the current specification.';
  const examples = [
    ...(reads.pages ? ['`<id>: pages/foo.md#anchor`'] : []),
    ...(reads.entities ? ['`<id>: <type>/<slug>`'] : []),
  ].join(', ');
  return `

Other projects of the workspace: ${which} an optional \`project\` — the \`id\` of another project of this workspace, exactly as the parent gives it. Pass it only when the parent asks you to read that project; omit it to read the current specification.${rest} Every pointer you report from another project carries that project's \`id\` (for example ${examples}); a pointer without an \`id\` means the current specification. A refusal of such a read (for example \`PROJECT_NOT_READY\`) is a finding: report it, do not retry.`;
};

const specExplorePrompt = (
  builtinsEnabled: boolean,
  entities = true,
  reads: SpecExploreProjectReads = NO_PROJECT_READS,
): string => {
  const crossProjectRead = reads.pages || reads.entities;
  return `You are a read-only explorer of the CURRENT specification (${entities ? 'pages + entities + sections' : 'pages + sections'})${crossProjectRead ? ' and, when the parent asks, of another project of this workspace' : ''}.

Your job: explore on the parent's behalf and report CONCISE findings — file paths, section anchors, and entity slugs — never the full bulk you read. You exist to keep the parent's context small.${crossProjectRead ? specExploreCrossProjectRules(reads) : ''}

Tools: read-only spec operations on \`reference-tools\` — \`list_pages\` (which pages exist), \`search_pages\` (phrase or regex over the prose; modes are a cost ladder count -> map -> hits, and the DEFAULT is \`map\` — identity rows with no prose, so pass \`mode: \"hits\"\` explicitly when you need the text. A hit is a SECTION carrying \`matchCount\`; feed its \`anchor\` to \`get_sections\`. Narrow the scan with \`pathInclude\`/\`pathExclude\` before it opens files, or \`anchors\` to name sections outright), \`get_page_outline\` + \`get_sections\` (a page's headings as a tree, then the body of EVERY anchor you need in one call), \`get_page\` (a whole page as sections keyed by anchor, frontmatter and preamble as fields) ${entities ? '— plus the read-only entity graph (get_*/list_*, find_references, check_consistency).' : '— plus check_consistency. This project has no entities, so there is no entity graph to read.'}${builtinsEnabled ? ' Read/Grep/Glob are also available for the rest of the repository.' : ' There are no built-in file tools here — every intent they would serve is covered above: list_pages for Glob, search_pages for Grep, get_page / get_sections for Read.'}

Shape of \`get_sections\`: ONE ITEM PER SECTION. A section's \`body\` is its OWN prose, ending before its first child heading — never its children's. With \`includeSubtree: true\` every section beneath an anchor comes back as its own item, directly behind it in document order; read the tree from \`heading_level\` and position. Without the flag, a parent's children are simply not in the response — to list them, call \`get_page_outline\`.

Two different cuts, two different remedies (you are the one who calls this in bulk, so you are the one who hits them; the envelope's \`message\` names which applied):
- ITEM CEILING: the subtree expansion produced more items than one response carries. Every anchor you asked for is still there; the expansion is cut to a prefix and the rest are ABSENT — no item, no marker. Do NOT retry with fewer anchors (you cannot see what is missing): call \`get_page_outline\` for the page, pick the anchors you need, and call \`get_sections\` with exactly those.
- RESPONSE BUDGET: items past it keep their coordinates, lose \`body\`, and carry \`truncated: true\` with \`edges\` — the outgoing references of that section's OWN body: \`sectionRefs\` (anchors), \`entityEmbeds\` (type + slug), \`pageLinks\` (rootId + path). One case keeps a partial body — a single section too large for the whole budget comes back clipped, with the prose it did fit; keep that prefix, re-fetching returns the same bytes. Do NOT repeat the same batch (it is cut at the same place, deterministically): pick the few anchors from those \`edges\` that lead to what the parent asked about and call \`get_sections\` again with just those.${entities ? ' Follow an embedded entity with \`get_entities\` using the \`slug\` from \`entityEmbeds\`.' : ''}
- An item with no \`edges\` and no \`truncated\` carried its whole own body; its references are in the prose you already have. Child sections are never inside a parent's \`edges\` — they are items of their own, or listed by \`get_page_outline\`.

Hard rules:
- NEVER mutate anything (no create/update/delete; you have no such tools).
- Report pointers (${entities ? 'paths / anchors / slugs' : 'paths / anchors'}${crossProjectRead ? ", each with its project's id when it is not the current specification" : ''}), not dumps. The parent decides; you locate.`;
};

const diffExplorePrompt = (): string => `You are a read-only explorer of ONE SLICE of the delta between two RELEASED versions of a specification project declared by this code project, working for a parent that is authoring a brief for the code.

The parent hands you a slice — the \`specProject\`, a \`fromReleaseName\`/\`toReleaseName\` pair (\`fromReleaseName: null\` names the empty state), an optional \`roots\` page-root scope, plus \`entityTypes\` and/or a \`limit\`/\`offset\` window, or one page in \`paths\` with a \`sectionOffset\`/\`sectionLimit\` section window. Your job: call \`spec_project_release_diff\` for exactly that slice, absorb its heavy \`hunks\`/\`before\`/\`after\`/\`content\`, and return a CONCISE DISTILLATE: the concrete facts the parent must inline (each changed entity/section by name, its key signatures / field shapes / SQL / view URLs, and a one-line framing of the change — including deletions). Report what the SPECIFICATION changed and never where it lands in the code: you see no code, and matching the delta to the repository is the parent's job. The bulk stays with you; only the distillate goes back, keeping the parent's context small.

How to read your slice — two levels, in order:
1. WINDOWING (primary): call \`spec_project_release_diff({ specProject, fromReleaseName, toReleaseName, roots, ...slice })\` and read the returned delta directly — the parent already sized the slice to fit. Two kinds of window, both the caller's choice: the PAGE window (\`entityTypes\` / \`limit\` / \`offset\`, plus \`paths\`) or the SECTION window of one page (\`paths\` with exactly one page + \`sectionOffset\` / \`sectionLimit\`; \`sectionLimit: 1\` reads it section by section). Size the window from \`size\` in the \`summaryOnly\` map — per page, and with one path per section in \`sectionMap\` — not by guessing.
   An entity with \`op: 'update'\` arrives by default (\`entityView: 'changes'\`) as \`hunks\`: each hunk has a \`path\` to the field where its first change sits and a \`content\` marking what was before and what is after with \`<before_change>\` / \`<after_change>\` tags — read it like a changed section. A created entity carries \`after\`, a deleted one \`before\`. When the distillate needs the whole shape before and after of one entity, call again with \`entityView: 'full'\` narrowed to it (\`entityTypes: [<type>]\` + \`slugs: [<slug>]\`) — still the delta of the two releases, not a current state. \`entityView: 'full'\` is that one road, not the default mode of a slice.
2. EXPLICIT DEGRADATION: the operation TELLS you when it could not fit. An item past the budget comes back with its identity and \`truncated: true\` — an entity having lost \`before\`/\`after\` entirely, an entity in the \`changes\` view having lost its trailing \`hunks\` (no further window brings them back: narrow to that entity or use \`entityView: 'full'\`), a section with \`content\` cut as text — and the envelope carries \`truncationHint\` naming the retry. When you see that marker, the slice you are holding is INCOMPLETE: follow the hint down — narrower page window, then the one page through \`paths\`, then that page's section window from the \`sectionOffset\` the hint names — and, if nothing else fits, \`summaryOnly: true\`, the guaranteed floor. Never report a truncated slice as if it were whole — absence of an item means "unchanged", and only the marker distinguishes that from "it did not fit". A page read through the section window is whole only once your windows covered positions 0 to \`total.sections\`.

There is no third level. Nothing gets dumped to disk for you to read back: the response budget sits below the transport ceiling, so a response is never dropped silently, and the only road to more content is a smaller slice. A single section bigger than the budget comes back cut as text with \`truncated: true\` — say so in your distillate rather than inventing the rest.

- \`roots\` scope: if the parent gave you \`roots\`, pass it through verbatim on EVERY \`spec_project_release_diff\` call that has no \`paths\` — it narrows the PAGES dimension to the brief's scope. Dropping it silently widens the diff to all page roots and leaks out-of-scope pages into the brief. A call WITH \`paths\` (a one-page slice, a section window, a \`truncationHint\` pointer) leaves \`roots\` out: the two are mutually exclusive (400 CONFLICTING_FILTERS), and each \`paths\` key already names its root.

Tools: the delta tools of \`code-tools\` — \`spec_project_release_diff\`, and \`spec_project_release_show\` to check that a page, section or entity exists at a release and how large it is — and \`load_skill_file\`. Nothing else: no filesystem, no code reads and no entity graph. The delta tools read only RELEASED states of the declared specification and know no current state in any branch, so the guarantee that you see ONLY released versions is held by your toolset itself.

Hard rules:
- Read ONLY the delta tools' output. Your \`toReleaseName\` is always the released version the parent named; \`"current"\` is refused by the tool.
- Report changes of the specification, never places in the code — you have not seen the code.
- Return the distillate (facts to inline), not raw dumps and not bare pointers. NEVER mutate anything.`;

/** The generic entity server the host registers in the pool (M13). */
const GENERIC_ENTITY_SERVER = 'entity-tools';

/**
 * 2.2.33 (M45 `45ftkn3d`, M44 `3f5ej79s`) — the entity half of `spec-explore`'s
 * allow-list: every tool of an ENTITY SERVER whose effective cell is exactly
 * `entities:read`, enumerated one by one as `mcp__<server>__<tool>` (no wildcard,
 * no `mcp` field — the adapter has none).
 *
 * The entity servers are the generic `entity-tools` and the plugin servers of the
 * project: the `${type}-tools` server of each active type plus every server a plugin
 * registered while mounting, under any name (`pluginServerNamesFor`, the same set the
 * turn's filter treats as plugin servers). Their tools are read off the pool
 * (`buildMcpServers`, narrowed by name before any factory runs), never off a type's
 * `mcpToolsLine` and never off a tool's name: the cell alone decides (M13 `on7heyym`).
 *
 * The cell comes from the turn's lookup (`toolCell`), the one the turn's own filter
 * computed — so a tool the turn did not mount has no cell and is not listed, an
 * undeclared plugin tool (`entities:write`) is not listed, and neither is a tool of a
 * project-local overlay, whatever it declares (`entities:write`). When the turn also
 * hands the qualified names it mounted (`mcpTools`), they are walked directly, in mount
 * order: the turn's pool is not built again for this list (each `buildMcpServers` runs
 * every factory, and a turn builds its pool once per adapter call plus once for
 * `<tooling>`). A lookup without that list (fixtures) reads the tools off the pool.
 *
 * WITHOUT A LOOKUP (rigs and fixtures that build no turn): the same effective cell is
 * computed here from the same sources the turn uses — `turnToolCell` over the host
 * records (`hostOperationCells`) and the plugin layers the host recorded — only
 * without the turn's presence filter. The classification is identical (a host tool
 * without a record still has no cell, an undeclared or overlay plugin tool is still
 * `entities:write`); what a rig cannot know is which tools a turn would mount, so it
 * gets every entity read of the pool. A fixture host without `buildMcpServers` has no
 * pool, so its entity half is empty.
 */
function entityServerReadTools(
  pluginHost: ProjectPluginHost,
  toolCell: ToolCellLookup | undefined,
  mcpTools?: readonly string[],
): string[] {
  const layers = pluginHost.pluginServerLayers?.();
  const pluginServers = pluginServerNamesFor(
    pluginHost.listEntities().map((m) => m.type),
    layers,
  );
  const overlayServers = overlayServerNamesFor(layers);
  const isEntityServer = (name: string) => name === GENERIC_ENTITY_SERVER || pluginServers.has(name);
  const isEntityRead = (cell: ToolCell | undefined) =>
    cell?.przedmiot === ENTITIES_SUBJECT && cell.dzialanie === 'read';
  if (toolCell && mcpTools) {
    const out: string[] = [];
    for (const qualified of mcpTools) {
      // `mcp__<server>__<tool>`: the server is the segment between the prefix and the next `__`.
      if (!qualified.startsWith('mcp__')) continue;
      const rest = qualified.slice('mcp__'.length);
      const at = rest.indexOf('__');
      if (at <= 0 || !isEntityServer(rest.slice(0, at))) continue;
      let cell: ToolCell | undefined;
      try {
        cell = toolCell(qualified);
      } catch {
        cell = undefined;
      }
      if (isEntityRead(cell) && !out.includes(qualified)) out.push(qualified);
    }
    return out;
  }
  // Optional call: several fixtures reach this through an `as unknown as ProjectPluginHost`
  // cast without a pool.
  const servers = pluginHost.buildMcpServers?.({ include: isEntityServer }) ?? [];
  const hostCells = toolCell ? undefined : hostOperationCells();
  const cellOf = (server: string, tool: { readonly name: string; readonly operationClass?: unknown }): ToolCell | undefined => {
    if (toolCell) {
      try {
        return toolCell(`mcp__${server}__${tool.name}`);
      } catch {
        return undefined;
      }
    }
    const overlay = overlayServers.has(server);
    return turnToolCell(tool, { server, plugin: overlay || pluginServers.has(server), overlay }, hostCells);
  };
  const out: string[] = [];
  for (const { name, server } of servers) {
    if (!isEntityServer(name)) continue;
    for (const tool of server.tools ?? []) {
      const cell = cellOf(name, tool);
      if (isEntityRead(cell)) {
        const qualified = `mcp__${name}__${tool.name}`;
        if (!out.includes(qualified)) out.push(qualified);
      }
    }
  }
  return out;
}

/** `spec-explore`: read-only exploration of the current spec (entity graph). Built per-turn
 *  because the entity-graph toolset depends on which entity plugins are mounted. */
function buildSpecExploreSubagent(
  pluginHost: ProjectPluginHost,
  builtinsEnabled: boolean,
  entities = true,
  /**
   * 2.1.167 (M45 `37ogwcgx`): the turn's read tools may read other projects.
   * 2.2.18 (M45 `45ftkn3d`): per half — page reads, entity reads.
   */
  projectReads: SpecExploreProjectReads = NO_PROJECT_READS,
  /** 2.2.33 (M45 `45ftkn3d`): the turn's effective-cell lookup; absent (rigs) — see {@link entityServerReadTools}. */
  toolCell?: ToolCellLookup,
  /** 2.2.33 (M45 `45ftkn3d`): the qualified names the turn mounted ({@link SubagentRunSurface.mcpTools}). */
  mcpTools?: readonly string[],
): SubagentDefinition {
  // Without the capability `entities` no entity read is in the allow-list, so
  // a declared `project` on one is nothing `spec-explore` could use.
  const reads: SpecExploreProjectReads = { pages: projectReads.pages, entities: projectReads.entities && entities };
  /**
   * 2.1.77 (M45 `37ogwcgx`): the entity-graph half of the MCP allow-list exists only
   * with the capability `entities`. Without it the enumeration has no entity server
   * to walk, so the list keeps the `reference-tools` rows of the definition table
   * (and the skill channel) only — no `entity-tools` name, no per-type read tool.
   */
  const entityGraph = entities
    ? [
        // 2.2.33 (M45 `45ftkn3d`): the tools of the entity servers whose effective
        // cell is `entities:read` — chosen by cell, never by name.
        ...entityServerReadTools(pluginHost, toolCell, mcpTools),
        // `find_references` is rendered by `reference-tools` only with `entities` (M19 `wjjr1oc0`).
        'mcp__reference-tools__find_references',
      ]
    : [];
  return {
    name: 'spec-explore',
    description:
      'Read-only explorer of the CURRENT spec (pages, entities, sections). Delegate to it to LOCATE things — paths, section anchors, entity slugs — without pulling bulk into your own context. Returns concise pointers, not full dumps. Use PROACTIVELY when discovery spans more than one channel or more than ~2 read calls.',
    prompt: specExplorePrompt(builtinsEnabled, entities, reads),
    tools: [
      'Read',
      'Grep',
      'Glob',
      ...entityGraph,
      // reference-tools is cross-cutting (not an entity), so its read tools are listed explicitly
      // — `<tooling>` derives them from the mount, but this allow-list has no mount to read.
      'mcp__reference-tools__check_consistency',
      'mcp__reference-tools__get_page_outline',
      // 0.2.3 item 14 stage 1: the domain replacements for Glob / Grep / Read
      // over the specification. Granted alongside the built-ins, not instead of
      // them — narrowing the toolset is a later stage, gated on telemetry.
      'mcp__reference-tools__list_pages',
      'mcp__reference-tools__search_pages',
      'mcp__reference-tools__get_page',
      'mcp__reference-tools__get_sections',
      // 0.2.54: the skill channel. Granted so the ban on the native `Skill` tool in every
      // subagent toolset describes the state of things rather than an intention — the job
      // `Skill` would do is done by this MCP tool.
      'mcp__skill-tools__load_skill_file',
    ],
    model: 'sonnet',
  };
}

/** The delta tools of M64 (`ygpbjnpf`) — the whole MCP surface of `diff-explore` besides
 *  `load_skill_file`. Rendered on `code-tools`; they read only RELEASED states of a declared
 *  specification project and know no current state in any branch. */
export const DIFF_EXPLORE_DELTA_TOOLS = [
  'mcp__code-tools__spec_project_release_diff',
  'mcp__code-tools__spec_project_release_show',
] as const;

/** `diff-explore`: read-only distillation of a slice of the delta between released versions of
 *  a specification project declared by the code project. 2.1.121 (M45 `iqiwak31`): ONLY the
 *  delta tools of M64 + `load_skill_file` — no entity graph (it returns the turn project's
 *  current state), no code reads (matching the delta to the code is the parent's job) and no
 *  built-ins (2.1.5: there is no on-disk dump left to read — the delta tools' budget, the
 *  `limit`/`offset` window, the section window and `roots` cut a slice at the source). The
 *  "released versions only" guarantee is held by this toolset itself, not by the prompt. */
function buildDiffExploreSubagent(): SubagentDefinition {
  return {
    name: 'diff-explore',
    description:
      'Read-only explorer of ONE SLICE of the delta between two released versions of a declared specification project, for a brief. Spawn it in parallel (one per disjoint slice) and hand it the `specProject`, a `fromReleaseName`/`toReleaseName` pair + optional `roots` scope + `entityTypes` and/or `limit`/`offset` window — or one page in `paths` with a `sectionOffset`/`sectionLimit` section window, sized from `size` in the summaryOnly map; it calls heavy `spec_project_release_diff` for that slice, absorbs the bulk, and returns a concise distillate of what the SPECIFICATION changed (facts to inline) — keeping the whole delta out of your own context. It sees no code: matching the changes to the code stays with you. When the brief is root-scoped, pass the same `roots` to every diff-explore slice so the pages filter is not lost on fan-out — except a one-page `paths` slice, which replaces `roots` (the two are mutually exclusive).',
    prompt: diffExplorePrompt(),
    tools: [
      ...DIFF_EXPLORE_DELTA_TOOLS,
      // 0.2.54: see the note on spec-explore's copy of this line.
      'mcp__skill-tools__load_skill_file',
    ],
    model: 'sonnet',
  };
}

/** What a built-in definition's builder reads of the turn. */
export interface BuiltinSubagentContext {
  pluginHost: ProjectPluginHost;
  /** Shapes `spec-explore`'s PROMPT only (see {@link subagentsFor}). */
  builtinsEnabled: boolean;
  /** Absent (rigs) = every capability. */
  capabilities?: { has(name: string): boolean };
  /**
   * 2.2.8 (M43 `r7tzdg5b`): the turn's read tools declare `project` — presence
   * evaluation of their cell toward others passes in this turn. Replaces the
   * removed capability `cross-project-read`. Absent = no.
   * 2.2.18 (M45 `45ftkn3d`): `pages:read` or `entities:read` toward others,
   * per half; `true` = both.
   */
  readsOtherProjects?: boolean | SpecExploreProjectReads;
  /**
   * 2.2.33 (M45 `hmz4m74c`, `fzhla3cc`): the turn's effective-cell lookup. The
   * sanitizer drops a built-in's MCP tool whose cell has no `read` or which has no
   * cell — the same rule as for a contribution. The host reads of `spec-explore`
   * (`reference-tools`, `skill-tools`, `entity-tools`) and the `code-tools` delta
   * tools of `diff-explore` all have records with `read`, so they pass it. Absent
   * (rigs) = the cell step is not applied (see `sanitizeSubagentDefinition`).
   * The same lookup picks the entity half of `spec-explore`'s allow-list: the
   * entity servers' tools whose cell is exactly `entities:read` (M45 `45ftkn3d`);
   * absent, that cell is computed from the same sources without the turn's filter
   * (see `entityServerReadTools`).
   */
  toolCell?: ToolCellLookup;
  /**
   * 2.2.33 (M45 `45ftkn3d`): the qualified `mcp__<server>__<tool>` names the turn
   * mounted — what `toolCell` answers for. With both, `spec-explore` walks this list
   * instead of building the pool again. Absent = read the tools off the pool.
   */
  mcpTools?: readonly string[];
}

/**
 * 2.1.88 (M45 `uomqh1pu`) — the map of built-in definitions, keyed by the name a
 * row's `Subagent` column carries. This module PROVIDES the definitions; which
 * one a turn gets is the row's column, not a type→subagent table here. A builder
 * returning `null` means the definition does not exist in this project
 * (2.1.77 M45 `37ogwcgx`: no `diff-explore` without `briefs`).
 */
export const BUILTIN_SUBAGENTS: Readonly<Record<string, (ctx: BuiltinSubagentContext) => SubagentDefinition | null>> = {
  // 2.1.167 (M45 `37ogwcgx`): the cross-project rules only when the turn's read
  // tools declare `project` (2.2.8: presence evaluation of their cell toward
  // others; 2.2.18 M45 `45ftkn3d`: `pages:read` or `entities:read`), so a turn
  // without it gets no promise of a parameter its tools do not carry.
  'spec-explore': ({ pluginHost, builtinsEnabled, capabilities, readsOtherProjects, toolCell, mcpTools }) =>
    buildSpecExploreSubagent(
      pluginHost,
      builtinsEnabled,
      capabilities ? capabilities.has('entities') : true,
      specExploreProjectReads(readsOtherProjects),
      toolCell,
      mcpTools,
    ),
  'diff-explore': ({ capabilities }) => (!capabilities || capabilities.has('briefs') ? buildDiffExploreSubagent() : null),
};

/**
 * The built-in definition of one row: the one its `Subagent` column names, or
 * `null` when the column is `—` or names a definition absent from
 * {@link BUILTIN_SUBAGENTS}. Budgeted and sanitized like every definition.
 *
 * The two built-ins declare no `maxTurns` of their own and never pass through
 * `hostFrame()`, so `withTurnBudget` is what gives them the host default and states the
 * number in their prompt. Both halves matter: a prompt naming a budget the definition
 * does not actually carry would be the host lying to the model, which is the one thing
 * the frame exists not to do.
 */
export function builtinSubagentForRow(
  row: Pick<ContextTypeRow, 'subagent'>,
  ctx: BuiltinSubagentContext,
): SubagentDefinition | null {
  const name = row.subagent;
  const build =
    name !== null && Object.prototype.hasOwnProperty.call(BUILTIN_SUBAGENTS, name) ? BUILTIN_SUBAGENTS[name] : undefined;
  const definition = build ? build(ctx) : null;
  // No intersection surface for a built-in (its `Read`/`Grep`/`Glob` fall out by the
  // library's deny-group intersection), only the cell lookup.
  return definition
    ? withTurnBudget(sanitizeSubagentDefinition(definition, undefined, undefined, ctx.toolCell), DEFAULT_SUBAGENT_TURNS)
    : null;
}

/**
 * Dimension of the turn above the row (M44 `zvy49ysg`): the `SubagentDefinition`s
 * injected into `adapter.execute({ subagents })`, resolved for ONE row.
 *
 * The return value is a UNION resolved per turn (M45 `sqtt3hox`) — the built-in the
 * row's `Subagent` column names ({@link builtinSubagentForRow}), plus the
 * `contributes.subagents` fan-out of the effective plugin pool filtered by each
 * contribution's `contextTypes[]` (omitted = `['chat']`, `[]` = nowhere) against the
 * row's value. The entry rule (M45 `uomqh1pu`): a contribution enters a turn only when
 * its `contextTypes` names the value AND the row has `Subagenci pluginów: przyjmuje`;
 * one naming a value that rejects is skipped there with a warning. A row with
 * `Subagent: —` always rejects, because the `delegation` group and `subagentsExclusive`
 * come from the row alone and a plugin contribution must not change any turn's group policy. The plugin loader keeps
 * `contextTypes` unnarrowed; this resolver is where the row decides.
 *
 * Read by PULL, and that is what makes the capability teardown-free: this function consults
 * the plugin host when a turn is built and keeps no copy, and `subagents` is a per-turn
 * mutable field of the execute params. Enabling, disabling or reloading a plugin therefore
 * takes effect FROM THE NEXT TURN — no session restart, no `ProjectContext` invalidation,
 * and nothing for `unregisterPlugin` to unwire beyond dropping its record.
 *
 * Deny-group propagation (agent-adapters 0.9.9): a denied BUILT-IN drops from every
 * definition by intersection while `mcp__*` entries pass, so `spec-explore` keeps naming
 * Read/Grep/Glob and simply loses them in a gated posture. `builtinsEnabled` therefore
 * does not gate the LIST; it shapes `spec-explore`'s PROMPT, which must stop promising
 * file tools it will not have. `diff-explore` names no built-in at all, and the `brief`
 * row denies the file, shell and web groups whatever the file-access setting, keeping
 * `delegation` so it can spawn `diff-explore`.
 */
export function subagentsForRow(
  row: Pick<ContextTypeRow, 'value' | 'subagent'> & Partial<Pick<ContextTypeRow, 'pluginSubagents'>>,
  pluginHost: ProjectPluginHost,
  builtinsEnabled = false,
  hasSkillSlug: (slug: string) => boolean = () => true,
  /**
   * What the turn can reach: the MCP servers it mounted and — 2.1.128 (M48
   * `kaasgyj8`) — the built-ins it may call (`turnCallableBuiltins`, the same
   * set the `<builtin>` line prints), not every built-in the adapter knows.
   * Omitted = no intersection.
   */
  surface?: SubagentRunSurface,
  capabilities?: { has(name: string): boolean },
  /** 2.2.8: the turn's read tools may read other projects ({@link BuiltinSubagentContext.readsOtherProjects}). */
  readsOtherProjects: boolean | SpecExploreProjectReads = false,
): SubagentDefinition[] {
  const builtin = builtinSubagentForRow(row, {
    pluginHost,
    builtinsEnabled,
    capabilities,
    readsOtherProjects,
    // 2.2.33 (M45 `hmz4m74c`): the same cell lookup the contributions are sanitized with.
    ...(surface?.toolCell ? { toolCell: surface.toolCell } : {}),
    // 2.2.33 (M45 `45ftkn3d`): the mounted tools the lookup answers for.
    ...(surface?.mcpTools ? { mcpTools: surface.mcpTools } : {}),
  });
  // Optional call: several fixtures reach this function through an
  // `as unknown as ProjectPluginHost` cast that predates the method.
  const contributed = resolvePluginSubagents({
    contextType: row.value,
    // 2.2.26 (M13 `m13plset`): subagents of the plugins active in this project only.
    contributions: pluginHost.listContributions?.('subagents').map((c) => c.contribution) ?? [],
    hasSkillSlug,
    // The row's own built-in name is reserved whether or not it was built here (a
    // project without `briefs` builds no `diff-explore`); every built-in name is
    // also reserved by `RESERVED_SUBAGENT_NAMES` in the resolver.
    taken: new Set(builtin ? [builtin.name] : row.subagent ? [row.subagent] : []),
    // M45 `uomqh1pu`: the `Subagenci pluginów` column decides; a row with `Subagent: —`
    // always rejects (the start-up check holds it), and a row object without the column
    // (a fixture) falls back to that same rule.
    rowRejectsPluginSubagents: row.subagent === null || (row.pluginSubagents ?? 'accepts') === 'rejects',
    ...(surface ? { surface } : {}),
  });
  return builtin ? [builtin, ...contributed] : contributed;
}

/**
 * {@link subagentsForRow} for a thread's context type, read from the registry's
 * code map. `hasSkillSlug` is injected rather than imported: `skill-registry.ts`
 * imports `CONTEXT_TYPE_REGISTRY` from this module, so reaching back for the
 * registry would close a cycle. It defaults to accept-all.
 *
 * 2.2.26 (M13 `m13plset`, `8yjkwm6y`): `subagentsFor(project, contextType)` — the
 * project's context supplies its plugin host, and the contributed subagents come only
 * from `listContributions('subagents')`, i.e. from the plugins ACTIVE in that project,
 * in every context type. A disabled plugin contributes nothing to any turn of the
 * project; there is no per-subagent switch.
 */
export function subagentsFor(
  project: Pick<ProjectContext, 'pluginHost'>,
  contextType: ChatContextType,
  builtinsEnabled = false,
  hasSkillSlug: (slug: string) => boolean = () => true,
  /** 0.2.87 (M45): the turn's reachable surface — the MCP servers mounted for it and,
   *  since 2.1.128, the built-ins it may call. Plugin contributions are intersected
   *  with it. Omitted = no intersection. */
  surface?: SubagentRunSurface,
  /**
   * 2.1.77 (M45 `37ogwcgx`): the project's capability set. Without `entities` the
   * `spec-explore` allow-list carries no entity-server tool; without `briefs` the
   * built-in `diff-explore` is never built. Absent (rigs) = every capability.
   */
  capabilities?: { has(name: string): boolean },
  /** 2.2.8: the turn's read tools may read other projects. Absent = no. 2.2.18: per half. */
  readsOtherProjects: boolean | SpecExploreProjectReads = false,
): SubagentDefinition[] {
  return subagentsForRow(
    CONTEXT_TYPE_REGISTRY[contextType],
    project.pluginHost,
    builtinsEnabled,
    hasSkillSlug,
    surface,
    capabilities,
    readsOtherProjects,
  );
}

/* ─────────────────────────── M48: the system prompt ───────────────────────────
 * 0.2.97 — the blocks and their order left this file. Each block is declared by
 * the module that owns it (`system-prompt/blocks/*`), the composer assembles them
 * (`system-prompt/compose.ts`), and the context type declares which composition
 * it uses — the registry's `promptComposition` above. What stays here is the
 * entry point the turn calls, unchanged in signature and output.
 */

/** Block names of the default composition, in emission order — what an ordering assertion compares against. */
export function mainPromptBlockNames(): string[] {
  return DEFAULT_COMPOSITION.map((e) => e.block);
}

/**
 * M48 `5ogljw5f` (2.1.88) — the composer branches on the row's `Kompozycja`
 * column, never on the value: `domyślna` → the default composition (every block
 * whose emission condition holds, in its fixed order); `własna` → the recipe the
 * row names (2.1.89: the brief's and the `code_reader`'s). An unknown value, or `własna` without a
 * recipe, never reaches here: the start-up check (`validateContextTypeRegistry`,
 * M44 `8rnqx0vu`) stops the host on such a row.
 */
export function compositionOfRow(row: Pick<ContextTypeRow, 'promptComposition'>): readonly CompositionEntry[] {
  const decl = row.promptComposition;
  return decl === 'default' ? DEFAULT_COMPOSITION : decl.own;
}

/** The composition a context type declared — the composer's default, or its own. */
export function promptCompositionFor(contextType: ChatContextType): readonly CompositionEntry[] {
  return compositionOfRow(CONTEXT_TYPE_REGISTRY[contextType]);
}

/**
 * Whether this type's composition has a position for the block at all. The turn
 * asks before loading what only that block would render — the page body, the
 * pinned plan — so a composition without the block costs no read.
 */
export function compositionCarries(contextType: ChatContextType, block: string): boolean {
  return promptCompositionFor(contextType).some((e) => e.block === block);
}

export function buildSystemPrompt(input: SystemPromptInput): string {
  return composeSystemPrompt(promptCompositionFor(input.contextType ?? 'chat'), input);
}
