/* ─────────────────── M05/M33: policy for plugin-contributed subagents ───────────────────
 * A plugin may contribute programmatic subagents through `contributes.subagents[]`. The
 * raw contributions ride the plugin record and the project-local overlay untouched and are
 * read through `ProjectPluginHost.listContributions('subagents')` — the subagents of the
 * plugins ACTIVE in the project only (2.2.26, M13 `m13plset`: an inactive plugin contributes
 * nothing); EVERYTHING that turns them into something safe to hand the runtime lives here,
 * and is applied per turn by `subagentsFor(project, contextType)`, which reads them off the
 * project's own plugin host.
 *
 * Why the guards are heavier than the ones the internal-skill resolver needs: the shape is
 * borrowed from `resolveForContext` — a union of a hardcoded source and a plugin fan-out,
 * resolved per turn by a pull consumer — but the PRICE OF A HIT differs. A place in the
 * skill listing costs a line of prompt; a delegation to a subagent costs a WHOLE TURN with
 * its own model, and the routing that picks it reads plugin-supplied `description` prose
 * that cannot be switched off.
 *
 * This module deliberately does NOT import the skill registry: `skill-registry.ts` imports
 * `CONTEXT_TYPE_REGISTRY` from `chat-context.ts`, so a dependency the other way would close
 * a cycle. Slug existence arrives as the injected `hasSkillSlug` predicate instead, supplied
 * at the one call site that already holds the registry.
 */

import type { SubagentDefinition, ToolGroup } from '@inharness-ai/agent-adapters';
import { buildClaudeCodeToolPolicy } from '@inharness-ai/agent-adapters/claude-code';
import type { ChatContextType } from '../../shared/entities.js';
import type { PluginSubagentContribution } from '../../shared/plugin-host/manifest.js';
import type { ToolCell } from '../operations/profile-gate.js';

/** Names owned by the host. A contribution claiming one is dropped, in EITHER layer —
 *  base pool or project-local overlay. This is the single asymmetry that survives between
 *  the two layers; everything else about them is equal. */
export const RESERVED_SUBAGENT_NAMES: ReadonlySet<string> = new Set(['spec-explore', 'diff-explore']);

/**
 * Round-trip CEILING — a loop-cutter, not a work budget.
 *
 * Set at 3× the highest budget any contribution in this project declares, so that a
 * declaration equal to the highest real need is not clamped by a number chosen to catch
 * runaways. A contribution PROPOSES `maxTurns`; the host clamps rather than rejecting,
 * because a number too large is a misjudgement, not a permission escalation. A value equal
 * to exactly this ceiling passes through untouched.
 *
 * `maxTurns` counts ROUND-TRIPS, not time. At this ceiling the binding limit on a long
 * review is therefore the run's WALL-CLOCK TIMEOUT — inherited from the parent run, there
 * being no per-subagent timeout — rather than the turn counter. Both exhaustions look the
 * same from the caller's side: silence. Both are covered by the same duty on the subagent
 * to report INCREMENTALLY rather than holding a verdict to the end.
 */
export const MAX_SUBAGENT_TURNS = 120;

/**
 * The budget a contribution that declares nothing is given. OMISSION IS LEGAL — an
 * envelope saying nothing about `maxTurns` is declaring "I have no opinion", not shipping a
 * packaging defect, so it draws no warning and no diagnostic entry.
 *
 * Sized for the two classes of work that legitimately have no opinion: exploratory runs,
 * which settle in a dozen-odd round-trips and leave this with room to spare; and reviewing
 * runs, whose read volume scales with the SIZE OF THE CHANGE rather than the difficulty of
 * the question — which is why a reviewer is expected to declare its own number explicitly
 * instead of leaning on this one.
 */
export const DEFAULT_SUBAGENT_TURNS = 40;

/** Closed enum. `model` reaches the SDK verbatim, BYPASSING the model catalogue, so an
 *  alias the catalogue knows but the SDK does not is forwarded unchanged and rejected
 *  mid-turn. An arbitrary literal is therefore a turn-failure vector, which is why an
 *  out-of-enum value rejects the entry at fan-out instead of being coerced. */
export const ALLOWED_SUBAGENT_MODELS: ReadonlySet<string> = new Set(['sonnet', 'haiku']);

/** Closed enum, for the same reason as `model` above and enforced the same way: `effort` is
 *  forwarded to the SDK verbatim by the adapter (`...a.effort ? { effort: a.effort } : {}`),
 *  the manifest is plain JSON so the TypeScript union buys nothing at the plugin boundary,
 *  and an out-of-enum literal fails the turn from the inside. */
export const ALLOWED_SUBAGENT_EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high']);

/** The built-in members of one tool group, as the adapter's catalog names them — any
 *  group of the running library's union (`shell`, `skills`, `product-files` included).
 *  `buildClaudeCodeToolPolicy([group]).deny` is the same catalog map
 *  (`CLAUDE_CODE_TOOL_GROUPS`) the adapter turns a removed group into; asking it one group
 *  at a time keeps each group's members its own. */
function groupMembers(group: ToolGroup): string[] {
  return (buildClaudeCodeToolPolicy([group])?.deny ?? []).filter(
    (tool): tool is string => typeof tool === 'string',
  );
}

/**
 * Primitives no subagent may hold — host-built or contributed. A closed list, NOT a
 * read/write taxonomy.
 *
 * `mcp__transagent-tools__runTransagent` is spelled out rather than imported from
 * `../mcp/transagent-tools.js`: that module pulls in zod, the plugin runtime and the
 * dispatcher for the sake of one string. `plugin-subagents.test.ts` imports both and
 * asserts they agree, which is the drift guard without the runtime edge.
 *
 * The family is DERIVED from the adapter's group catalog rather than listed — the members
 * of `delegation` (spawning and talking to a subagent), `orchestration` (harness-run
 * multi-step workflows and remote triggers), `shell` and `skills` (M45 `w3ygu2or`). Each
 * group is asked for ON ITS OWN: the `delegation` catalog does not carry the orchestration
 * tools, so subtracting it alone would leave them in a definition. The groups grow with
 * the library, so a contributed subagent cannot declare a member the host never listed.
 *
 * `shell` members are non-delegable because a row's restoration (`przywrócenie`, e.g. the
 * `chat` row bringing back `Bash`) is a decision about the MAIN TURN, not about delegation:
 * the restored identifier is in the run surface (`turnCallableBuiltins`, restorations
 * included), so step (1) alone would let a plugin subagent naming it keep a shell. The
 * `skills` member is `Skill`, whose job is done by `mcp__skill-tools__load_skill_file`.
 *
 * `Agent`/`Task`/`Skill`/`Bash` stay a literal floor: on a library without one of these
 * groups the derivation comes back empty (or `[undefined]`) and the ban would silently
 * vanish.
 */
export const NON_DELEGABLE_TOOLS: readonly string[] = [
  ...new Set([
    'Agent',
    'Task',
    'Skill',
    'Bash',
    ...groupMembers('delegation'),
    ...groupMembers('orchestration'),
    ...groupMembers('shell'),
    ...groupMembers('skills'),
    'mcp__transagent-tools__runTransagent',
  ]),
];

export type SubagentWarn = (message: string) => void;

/* `subagentsFor()` runs on EVERY turn, so a warning emitted straight to the console would
 * re-fire for the life of the process on a contribution nobody is going to fix today. Keyed
 * by message so each distinct problem is still said once. */
const warnedOnce = new Set<string>();
const defaultWarn: SubagentWarn = (message) => {
  if (warnedOnce.has(message)) return;
  warnedOnce.add(message);
  console.warn(message);
};

/** Test-only: drop the once-per-process warning memo. */
export function __resetSubagentWarnings(): void {
  warnedOnce.clear();
}

/**
 * 2.2.33 (M45 `fzhla3cc`, M44 `3f5ej79s`): the turn's EFFECTIVE CELL of one mounted MCP
 * tool, looked up by its qualified `mcp__<server>__<tool>` name — the cell the turn's own
 * filter computed with `turnToolCell` (a plugin tool's `entities:<action>` honouring the
 * base/overlay layer; a host tool's record cell). `undefined` means NO CELL: a host tool
 * without a record, a record without `przedmiot`/`dzialanie`, or a tool the turn did not
 * mount at all. The qualified name is only the ADDRESS of the lookup, never a
 * classification input: nothing here reads a verb out of it.
 */
export type ToolCellLookup = (qualified: string) => ToolCell | undefined;

/**
 * 0.2.87 (M45): what the RUN actually has — step (1) of the plugin sanitizer. A
 * contributed tool is kept only if this turn can reach it: an `mcp__<server>__<tool>`
 * whose server is mounted, or a built-in the runtime knows. Everything else is an
 * unknown entry, dropped with a warning — never a run error.
 *
 * 2.2.33 (M45 `hmz4m74c`): `toolCell` — the turn's effective-cell lookup, read by the
 * second half of step (2). Omitted = no cell source (see {@link sanitizeSubagentDefinition}).
 *
 * 2.2.33 (M45 `45ftkn3d`): `mcpTools` — the qualified `mcp__<server>__<tool>` names of
 * the tools the turn mounted, in mount order: the address list `toolCell` answers for.
 * The built-in `spec-explore` walks it for the entity servers' tools whose cell is
 * `entities:read`, so the turn's pool is not built once more for the allow-list.
 */
export interface SubagentRunSurface {
  mcpServers: ReadonlySet<string>;
  builtins: ReadonlySet<string>;
  toolCell?: ToolCellLookup;
  mcpTools?: readonly string[];
}

/**
 * Strip everything a subagent must not hold from ONE definition. Applied to the built-ins
 * too, which is the point: the rules "no `Skill`" and "no `runTransagent` in
 * `SubagentDefinition.tools`" used to be upheld by code review, and are now upheld by code.
 *
 * The steps, in order (M45 `hmz4m74c`):
 * 1. intersection with what the run has (`surface.mcpServers` / `surface.builtins`) —
 *    contributions only; the built-ins pass no intersection surface;
 * 2. the closed NON-DELEGABLE list first (members of `delegation`, `orchestration`,
 *    `shell` and `skills`, plus `runTransagent` — a `Bash` the row restored for the main
 *    turn passes step 1 and goes here), then every MUTATING MCP tool by its effective
 *    cell (M45 `fzhla3cc`): an `mcp__*` tool whose cell has no action `read`, or which has
 *    no cell at all, is dropped. The sanitizer classifies nothing itself and the tool name
 *    is not an input — the cell comes from `toolCell`, the turn's lookup;
 * 3. an unknown or subtracted entry is skipped with a warning.
 *
 * `toolCell` defaults to `surface.toolCell`; the built-ins pass it alone (no intersection).
 * WITHOUT A LOOKUP (rigs and fixtures that build no turn) there is no cell to read, so the
 * cell half of step (2) is not applied — it never falls back to guessing from the name. Every
 * real turn hands the lookup (`agent-turn.ts`), so this only affects callers that mount
 * nothing a subagent could call anyway.
 *
 * NEVER THROWS. A removed or unrecognised entry is dropped with a warning and the turn
 * starts without that tool; the alternative — failing the run — would let a plugin's typo
 * take down a turn it has no business affecting.
 */
export function sanitizeSubagentDefinition(
  def: SubagentDefinition,
  warn: SubagentWarn = defaultWarn,
  surface?: SubagentRunSurface,
  toolCell: ToolCellLookup | undefined = surface?.toolCell,
): SubagentDefinition {
  if (!def.tools) return def;
  const kept: string[] = [];
  for (const tool of def.tools) {
    // The manifest is plain JSON, so `tools: [null]` type-checks nowhere and arrives here
    // intact. `null.startsWith` would throw out of `subagentsFor()` and take the
    // whole turn with it — the one outcome this module promises never to cause.
    if (typeof tool !== 'string' || tool.trim() === '') {
      warn(`[subagents] "${def.name}": dropping a non-string entry from its toolset`);
      continue;
    }
    if (surface) {
      if (tool.startsWith('mcp__')) {
        const server = tool.split('__')[1] ?? '';
        if (!surface.mcpServers.has(server)) {
          warn(`[subagents] "${def.name}": dropping "${tool}" — server "${server}" is not mounted in this run`);
          continue;
        }
      } else if (!surface.builtins.has(tool)) {
        warn(`[subagents] "${def.name}": dropping unknown tool "${tool}" from its toolset`);
        continue;
      }
    }
    if (NON_DELEGABLE_TOOLS.includes(tool)) {
      warn(`[subagents] "${def.name}": dropping non-delegable tool "${tool}" from its toolset`);
      continue;
    }
    if (toolCell && tool.startsWith('mcp__')) {
      // The lookup may be supplied by a caller; a throwing one must still cost only the tool.
      let cell: ToolCell | undefined;
      try {
        cell = toolCell(tool);
      } catch {
        cell = undefined;
      }
      if (!cell) {
        warn(`[subagents] "${def.name}": dropping MCP tool "${tool}" — it has no effective cell in this turn, so it counts as mutating`);
        continue;
      }
      if (cell.dzialanie !== 'read') {
        warn(`[subagents] "${def.name}": dropping mutating MCP tool "${tool}" (cell ${cell.przedmiot}:${cell.dzialanie}) — subagents report, they do not write`);
        continue;
      }
    }
    kept.push(tool);
  }
  return { ...def, tools: kept };
}

/**
 * The turn budget, stated to the subagent as a number.
 *
 * A prompt may oblige a subagent to "stop reading and report before the budget runs out";
 * without the number that is an obligation imposed without the information needed to meet
 * it. So the host states it — once per definition, for EVERY definition in a run, the two
 * built-in explorers included.
 *
 * Detecting exhaustion itself stays where it was: with the incremental-reporting duty
 * below, the model's own count of its round-trips, and the run's wall-clock timeout.
 */
export function turnBudgetSection(turns: number): string {
  return `Your turn budget for this run: ${turns} round-trips.

- That number is EFFECTIVE, not proposed. It is what the host settled on after clamping or
  defaulting whatever your definition asked for, so it is the number you actually have.
- It is a CONSTANT, not a countdown. This prompt is composed once, at dispatch, and there is
  no channel to update it mid-run: you see the same number on your first turn and on your
  Nth. Counting your own round-trips against it is your job.
- A run cut off by exhaustion returns NOTHING to the parent — not a partial report, not an
  error, silence. So report INCREMENTALLY: surface the first finding while budget remains
  rather than holding a verdict to the end, because a verdict held to the end is lost whole.`;
}

/**
 * Give a definition the host's turn budget: set `maxTurns` to it and tell the model.
 *
 * Used for the BUILT-INS, which never pass through `hostFrame()` — a contributed definition
 * gets the same section inside the frame instead. Setting the field is not decoration, and
 * the reason is the opposite of the obvious one: nothing downstream supplies a budget of its
 * own. `agent-adapters` forwards `maxTurns` only when it is non-null and the SDK's
 * `AgentDefinition` has no default, so a definition that omits the field runs UNBOUNDED. The
 * frame would then state a ceiling the run does not actually have — a promise in the wrong
 * direction, but still the host telling the model something untrue.
 *
 * That also means this is where the built-ins ACQUIRE a bound they did not have before
 * 0.2.68. The trade is deliberate: a stated budget the model can ration against is worth
 * more than an unbounded run whose only real limit is the wall clock.
 */
export function withTurnBudget(def: SubagentDefinition, turns: number): SubagentDefinition {
  return { ...def, maxTurns: turns, prompt: `${def.prompt}\n\n${turnBudgetSection(turns)}` };
}

/**
 * The host's prompt frame. `SubagentDefinition.prompt` REPLACES the parent's system prompt
 * rather than extending it, so a subagent sees none of the blocks the host injects into the
 * parent — not the spec language, not the active writing style, not the entity/anchor
 * conventions. Everything a contributed subagent must not be free to omit therefore has to
 * be re-stated here, ahead of the plugin's own body.
 *
 * This duplicates what the tool sanitizer already enforces, on purpose and in two layers:
 * the prompt is the layer the model actually reads. Structurally it is the host's answer to
 * the transagent's `interactionRules`, and a plugin can neither skip nor rewrite it.
 *
 * 0.2.57 — the truncation protocol joined it, and the reason is the division of labour this
 * whole frame rests on: how to react to `truncated: true` is a property of the READ CHANNEL,
 * not of anyone's writing style. A plugin author contributes ORIENTATION — what the material
 * is and how it is organised — and should not have to rediscover, or worse re-invent, the
 * budget behaviour of tools the host owns. The host states the mechanics once per definition;
 * the body below states the orientation.
 *
 * The built-in explorers keep their own copy of the same protocol: they do not pass through
 * this frame at all (only `sanitizeSubagentDefinition` touches them), so the duplication is
 * two audiences rather than one rule written twice. The TURN BUDGET is the exception — it
 * reaches them too, through `withTurnBudget()` below, because the number has to be true for
 * every definition in the run and a built-in has no body of its own to state it in.
 */
export function hostFrame(contextType: ChatContextType, turnBudget: number): string {
  return `You are a read-only explorer subagent working on behalf of a parent agent inside a claude4spec specification project (context: ${contextType}).

The specification is written in its own language — follow the language of the material you read, and report in it.

Hard rules, set by the host and not negotiable by the plugin that defined you:
- NEVER mutate anything. You report; you never write. No create/update/delete/link operation is available to you, and you must not ask the parent to perform one on your behalf as a way around this.
- Report POINTERS, not dumps: file paths, section anchors and entity slugs, plus the few facts the parent must inline. You exist to keep the parent's context small — returning the bulk you read defeats the only reason you were spawned.
- You may not spawn another agent or delegate further (no Agent/Task), and you may not call runTransagent. Delegation is the parent's decision, not yours.
- You may not use the native Skill tool. When you need a skill's body, read it through \`mcp__skill-tools__load_skill_file\` — the same channel the parent uses.
- Stay inside the entry point you were given. Do not reach for the primitives of another interaction context.

Truncation protocol — how the read channels tell you they could not fit everything:
- An item that came back with \`truncated: true\` is INCOMPLETE, and only that marker distinguishes "did not fit" from "there is nothing there". Never report a truncated result as if it were whole.
- Such an item usually carries \`edges\` instead of a body — the outgoing references of the whole item, including the part you did not receive. Read them: they are the map to what you are missing.
- One case keeps a partial body: a single item too large for the entire budget comes back clipped, with the prose it did fit. Keep that prefix and use it; re-fetching returns the same bytes.
- Do NOT repeat the same call. The budget is spent in input order, deterministically, so it will be cut at exactly the same place. Narrow instead — fewer items, or the few addresses from \`edges\` that actually lead where the parent asked.
- An item with no \`edges\` was not truncated. Its references are in the content you already hold.

${turnBudgetSection(turnBudget)}

Your specific assignment follows.`;
}

export interface ResolveSubagentsOptions {
  contextType: ChatContextType;
  /** Raw contributions in DISCOVERY ORDER — base pool first, then project-local overlay. */
  contributions: readonly PluginSubagentContribution[];
  /** Does this slug exist in the internal skill registry? Injected to avoid an import cycle. */
  hasSkillSlug: (slug: string) => boolean;
  /** Names already claimed by host built-ins for this turn. */
  taken: ReadonlySet<string>;
  /** 0.2.87: the run's reachable surface; omitted = no intersection (legacy callers/tests). */
  surface?: SubagentRunSurface;
  /**
   * M45 `uomqh1pu`: the turn's registry row has `Subagenci pluginów: nie przyjmuje`. Such a
   * value gets no plugin contribution — one whose `contextTypes` names it is skipped there
   * with a warning, and enters normally in the other values it names. A row with
   * `Subagent: —` always rejects. Omitted = the row accepts.
   */
  rowRejectsPluginSubagents?: boolean;
  warn?: SubagentWarn;
}

/**
 * Validate, dedupe, frame and sanitize the plugin fan-out for ONE turn.
 *
 * Rejection is PER ENTRY and never takes down the package or the turn. That matters more
 * than it looks: the library's `validateSubagents` requires names to be unique within a
 * single call and throws BEFORE the run starts, so one duplicate escaping this function
 * would kill the whole turn rather than just its own contribution. Hence dedupe happens
 * here, ahead of dispatch, and NO PATH IN THIS FUNCTION THROWS.
 */
export function resolvePluginSubagents(opts: ResolveSubagentsOptions): SubagentDefinition[] {
  const { contextType, contributions, hasSkillSlug, taken, surface, rowRejectsPluginSubagents = false, warn = defaultWarn } = opts;
  const out: SubagentDefinition[] = [];
  const seen = new Set<string>();

  for (const c of contributions) {
    if (!c || typeof c !== 'object') continue;
    const { name, description, promptBody } = c;
    if (
      typeof name !== 'string' || name.trim() === '' ||
      typeof description !== 'string' || description.trim() === '' ||
      typeof promptBody !== 'string' || promptBody.trim() === '' ||
      !Array.isArray(c.tools)
    ) {
      warn(`[subagents] skipping a malformed contribution${typeof name === 'string' ? ` ("${name}")` : ''}: name, description, promptBody and tools[] are all required`);
      continue;
    }

    // The SELECTOR, not an error: omission means ['chat'], never "everywhere", and an explicit
    // `[]` means "nowhere" (M13 `irsmg4jn`) — it names no value, so it is skipped silently
    // below without a warning. A malformed value is neither — `.includes` on a non-array throws, so it is rejected loudly rather
    // than silently widened to every context.
    if (c.contextTypes !== undefined && !Array.isArray(c.contextTypes)) {
      warn(`[subagents] subagent "${name}" declares a non-array contextTypes; skipping this contribution`);
      continue;
    }
    const contextTypes = c.contextTypes ?? ['chat'];
    if (!(contextTypes as readonly string[]).includes(contextType)) continue;
    // The row, not the contribution, has the last word (M45 `uomqh1pu`): its `Subagenci
    // pluginów` column may reject plugin subagents. One cause of the warning only — "the row
    // does not accept plugin subagents" — of which a row with `Subagent: —` is a special case.
    // Named by value, so the warn-once memo still says it once per value it skips.
    if (rowRejectsPluginSubagents) {
      warn(`[subagents] subagent "${name}" lists context type "${contextType}", whose registry row does not accept plugin subagents; skipping this contribution in "${contextType}" threads`);
      continue;
    }

    if (RESERVED_SUBAGENT_NAMES.has(name) || taken.has(name)) {
      warn(`[subagents] plugin subagent "${name}" collides with a built-in name; the host's own definition wins and this contribution is skipped`);
      continue;
    }
    if (seen.has(name)) {
      warn(`[subagents] subagent name "${name}" is contributed more than once; keeping the first by discovery order and skipping this one`);
      continue;
    }

    // Rejected, not coerced: the value would reach the SDK verbatim and fail the turn from
    // the inside, which is strictly worse than never registering the entry.
    if (c.model !== undefined && !ALLOWED_SUBAGENT_MODELS.has(c.model)) {
      warn(`[subagents] subagent "${name}" declares model "${c.model}", which is outside the allowed set (${[...ALLOWED_SUBAGENT_MODELS].join(', ')}); skipping this contribution`);
      continue;
    }
    if (c.effort !== undefined && !ALLOWED_SUBAGENT_EFFORTS.has(c.effort)) {
      warn(`[subagents] subagent "${name}" declares effort "${c.effort}", which is outside the allowed set (${[...ALLOWED_SUBAGENT_EFFORTS].join(', ')}); skipping this contribution`);
      continue;
    }

    // An unknown slug costs the slug, not the entry.
    let skills: string[] | undefined;
    if (Array.isArray(c.attachInternalSkills) && c.attachInternalSkills.length > 0) {
      skills = c.attachInternalSkills.filter((slug) => {
        if (typeof slug !== 'string' || slug.trim() === '') return false;
        if (hasSkillSlug(slug)) return true;
        warn(`[subagents] subagent "${name}" attaches unknown internal skill "${slug}"; dropping the slug and registering the rest`);
        return false;
      });
      if (skills.length === 0) skills = undefined;
    }

    // Always resolves to a number, and the two ways of getting there are not the same event.
    // ABSENCE is a legal declaration ("no opinion"): it takes the host default silently, with
    // no warning and no diagnostic entry. A field that is PRESENT but unusable — a string, a
    // zero, a negative, a NaN — is a packaging defect like any other malformed field in this
    // resolver, so it warns and then takes the same default. A proposal above the ceiling is
    // CLAMPED, never rejected. The value below is the EFFECTIVE one, and it is what the frame
    // states to the model.
    let maxTurns = DEFAULT_SUBAGENT_TURNS;
    if (c.maxTurns !== undefined) {
      if (typeof c.maxTurns === 'number' && Number.isInteger(c.maxTurns) && c.maxTurns > 0) {
        maxTurns = Math.min(c.maxTurns, MAX_SUBAGENT_TURNS);
      } else {
        warn(
          `[subagents] subagent "${name}" declares an unusable maxTurns (${JSON.stringify(c.maxTurns)}); using the host default of ${DEFAULT_SUBAGENT_TURNS}`,
        );
      }
    }

    seen.add(name);
    out.push(
      sanitizeSubagentDefinition(
        {
          name,
          description,
          prompt: `${hostFrame(contextType, maxTurns)}\n\n${promptBody}`,
          tools: c.tools,
          ...(c.model ? { model: c.model } : {}),
          ...(c.effort ? { effort: c.effort } : {}),
          ...(skills ? { skills } : {}),
          maxTurns,
        },
        warn,
        surface,
      ),
    );
  }

  return out;
}
