/**
 * 2.1.88 (M44 `k3gkrn09`, `tug9fzdn`, `8rnqx0vu`) — the context-type registry as a
 * code map of the rows the owner modules contribute, the project registry derived
 * from it, and the start-up validation of its invariants.
 */

import type { ChatContextType, ChatPlanPosture } from '../../../shared/entities.js';
import { DomainError } from '../tags.js';
import type { OperationClass } from '../../operations/catalog.js';
import { KNOWN_OPERATION_CLASSES } from '../../operations/profiles.js';
import { CHAT_ROW } from './rows/chat.js';
import { CODE_READER_ROW } from './rows/code-reader.js';
import { CODEBASE_CHAT_ROW } from './rows/codebase-chat.js';
import { BRIEF_IMPLEMENTATION_ROW } from './rows/brief-implementation.js';
import { PAGES_READER_ROW } from './rows/pages-reader.js';
import { PATCH_ROW } from './rows/patch.js';
import { WORKFLOW_EDITOR_ROW } from './rows/workflow-editor.js';
import { rowRequiredCapabilities, type ContextTypeRow, type KeepableGroup } from './row.js';

/**
 * All operation classes the host catalog knows (M43 `l3route0`) — what `Klasy
 * operacji: wszystkie` stands for. Derived from the profile registry's single
 * copy of the vocabulary, not written out again.
 */
const ALL_OPERATION_CLASSES: readonly OperationClass[] = KNOWN_OPERATION_CLASSES;

/**
 * The consultation server (M11). 2.1.151 (M74 `t6h0l0p3`, M44 `3f5ej79s`): a value
 * with `Wejście: konsultacja` may name it (`codebase_chat` does); a consultation
 * chain is blocked by the peer-turn profile gate, which cuts the `peer` class.
 */
export const CONSULTATION_SERVER = 'c4s-tools';

/** The contributed rows, in registry order. */
export const CONTEXT_TYPE_ROWS: readonly ContextTypeRow[] = [
  CHAT_ROW,
  // 2.1.151 (M44 `3f5ej79s`, M74 `t6h0l0p3`): `codebase_chat` replaces the retired `brief`.
  CODEBASE_CHAT_ROW,
  PATCH_ROW,
  // 2.1.176 (M44 `3f5ej79s`): `pages_reader` (M02) replaces the retired `ask`, no alias.
  PAGES_READER_ROW,
  CODE_READER_ROW,
  // 2.1.103 (M44 `k3gkrn09` / `3f5ej79s`, M65 `pj3hrslu`).
  BRIEF_IMPLEMENTATION_ROW,
  // 2.1.129 (M44 `k3gkrn09` / `3f5ej79s`, M70 `spsrlmu3`).
  WORKFLOW_EDITOR_ROW,
];

/** The code map, keyed by value. */
export const CONTEXT_TYPE_REGISTRY: Readonly<Record<ChatContextType, ContextTypeRow>> = Object.fromEntries(
  CONTEXT_TYPE_ROWS.map((row) => [row.value, row]),
) as Record<ChatContextType, ContextTypeRow>;

/**
 * The row of the process-wide code map with the value `value`, or `undefined`
 * for a value outside it. A lookup by the value a caller already holds (e.g. a
 * workflow node's `contextType`); it names no value itself.
 */
export function contextTypeRowOf(value: string): ContextTypeRow | undefined {
  return Object.prototype.hasOwnProperty.call(CONTEXT_TYPE_REGISTRY, value) ? CONTEXT_TYPE_REGISTRY[value as ChatContextType] : undefined;
}

type CapabilitySet = { has(name: string): boolean };

/** Every capability, for call-sites without a project (rigs). */
const EVERY_CAPABILITY: CapabilitySet = { has: () => true };

/**
 * M44 `tug9fzdn` — the project registry: the rows whose required capabilities
 * (the contributing module's plus the row's own) the project has. A value outside
 * it does not exist in that project.
 */
export function projectContextTypeRows(
  capabilities: CapabilitySet = EVERY_CAPABILITY,
  rows: readonly ContextTypeRow[] = CONTEXT_TYPE_ROWS,
): ContextTypeRow[] {
  return rows.filter((row) => rowRequiredCapabilities(row).every((c) => capabilities.has(c)));
}

/** M44 `zvy49ysg` — the value a thread opened without naming a type gets: the one row with `Wejście: domyślny`. */
export function defaultContextType(capabilities: CapabilitySet = EVERY_CAPABILITY): ChatContextType {
  const row = projectContextTypeRows(capabilities).find((r) => r.entry.includes('default'));
  if (!row) throw new Error('context-type registry has no value with entry "default"');
  return row.value;
}

/** The `chat_thread` column of a plan binding — what a carrier row's `Wątek` must carry (M36 `m36bind01`). */
const PLAN_THREAD_COLUMN = 'plan_path';

/**
 * 2.1.176 (M10 `85oghrzh`) — the rule of the plan's carrier thread: the row with
 * `Wejście: domyślny` whose `Wątek` carries `chat_thread.plan_path`. The rule
 * reads the row's fields and names no value; `null` when the registry has no
 * such row (a project without `plans`).
 */
export function planCarrierRowOf(rows: readonly ContextTypeRow[]): ContextTypeRow | null {
  return rows.find((r) => r.entry.includes('default') && r.threadArtifact === PLAN_THREAD_COLUMN) ?? null;
}

/** The value of a plan's carrier thread in a project with these capabilities (M10 `85oghrzh`), or `null`. */
export function planCarrierContextType(capabilities: CapabilitySet = EVERY_CAPABILITY): ChatContextType | null {
  return planCarrierRowOf(projectContextTypeRows(capabilities))?.value ?? null;
}

/** The project's consultation value (`Wejście: konsultacja`), if any. */
export function consultationContextType(capabilities: CapabilitySet = EVERY_CAPABILITY): ChatContextType | null {
  return projectContextTypeRows(capabilities).find((r) => r.entry.includes('consultation'))?.value ?? null;
}

/**
 * The rows of a project registry given by its values (`AgentTurnDeps.contextTypes`,
 * i.e. `contextTypesFor(capabilities)`), in registry order. Absent (rigs) = every row.
 */
export function rowsOfRegistry(values: readonly string[] | undefined): ContextTypeRow[] {
  return values ? CONTEXT_TYPE_ROWS.filter((row) => values.includes(row.value)) : [...CONTEXT_TYPE_ROWS];
}

/**
 * M05 `6vum1iqz` / `POST /api/threads` — how the generic create-thread route
 * resolves the value of a new thread in ONE project registry:
 *   - `entry: "consultation"` → the row with `Wejście: konsultacja` (null when the
 *     registry has none — `PROJECT_WITHOUT_CONSULTATION`);
 *   - `context_type` → that value, only when its row has `nowy wątek` (or
 *     `domyślny`, which contains it); otherwise null — `VALIDATION`;
 *   - neither → the value with `Wejście: domyślny`.
 */
export function consultationRowOf(rows: readonly ContextTypeRow[]): ContextTypeRow | null {
  return rows.find((r) => r.entry.includes('consultation')) ?? null;
}

/** A row whose value may open a new thread: `nowy wątek`, or `domyślny`, which contains it. */
export function opensNewThread(row: ContextTypeRow): boolean {
  return row.entry.includes('new-thread') || row.entry.includes('default');
}

/**
 * 2.1.193 (L15 `6jkqb2h4`, M46 `exchr4q9`) — the delegation set of ONE project
 * registry: the rows with `Wejście: zlecenie`, and the row `domyślny`, which
 * contains it. In registry order; the module keeps no list of its own, so a
 * value joins the set by an edit of its row.
 */
export function dispatchRowsOf(rows: readonly ContextTypeRow[]): ContextTypeRow[] {
  const fallback = rows.find((r) => r.entry.includes('default'));
  return rows.filter((r) => r.entry.includes('dispatch') || r === fallback);
}

export function newThreadRowOf(rows: readonly ContextTypeRow[], value: string): ContextTypeRow | null {
  const row = rows.find((r) => r.value === value);
  return row && opensNewThread(row) ? row : null;
}

export function defaultRowOf(rows: readonly ContextTypeRow[]): ContextTypeRow {
  const row = rows.find((r) => r.entry.includes('default'));
  if (!row) throw new Error('context-type registry has no value with entry "default"');
  return row;
}

/** `Klasy operacji` as the set the profile gate admits. */
export function rowOperationClasses(row: ContextTypeRow): ReadonlySet<OperationClass> {
  return new Set(row.operationClasses === 'all' ? ALL_OPERATION_CLASSES : row.operationClasses);
}

/**
 * 2.1.96 (M44 `3f5ej79s`) — what a peer turn's `Klasy operacji` are narrowed to: a
 * consultation answers, it does not write the project. 2.1.151: + `brief` — an
 * artifact-proposal (plan, brief) is not a write of the project, nobody applies it
 * without the user.
 */
export const PEER_TURN_OPERATION_CLASSES: readonly OperationClass[] = ['read', 'plan', 'brief'];

/**
 * 2.1.96 (M44 `3f5ej79s`, `uovohiu4`) — the classes the profile gate admits in ONE
 * turn. Outside a peer turn: the row's `Klasy operacji`. In a peer turn (a turn of
 * a thread founded as a consultation thread, M05 `6vum1iqz` — the registry reads
 * the thread's origin, not its value) the row's classes are narrowed, beyond the
 * row's declaration, to their intersection with {`read`, `plan`, `brief`}. The
 * narrowing adds nothing: a row without `plan` or `brief` does not get it in a peer
 * turn, and it cuts `peer`, so a peer turn consults no further peer. In a workflow
 * sub-thread (a thread with `workflow_step_pin`) the classes
 * {@link WORKFLOW_STEP_WITHHELD_CLASSES} are taken away on top of that.
 */
export function turnOperationClasses(
  row: ContextTypeRow,
  turn: { peerTurn?: boolean; workflowStep?: boolean } = {},
): ReadonlySet<OperationClass> {
  let classes = rowOperationClasses(row);
  if (turn.peerTurn === true) classes = new Set(PEER_TURN_OPERATION_CLASSES.filter((c) => classes.has(c)));
  if (turn.workflowStep === true) {
    classes = new Set([...classes].filter((c) => !WORKFLOW_STEP_WITHHELD_CLASSES.includes(c)));
  }
  return classes;
}

/**
 * 2.1.198 (M44 `3f5ej79s`) — what the profile gate takes away, beyond the row, in
 * a workflow sub-thread (a thread with `workflow_step_pin`), in every value: the
 * classes `transagent` and `runs`. The run's graph is the only orchestrator of the
 * run, so the node's context agent opens no threads (`runTransagent`), no Remote
 * Runs (`run_remote`) and no workflow runs. The guarantee lives here, not in the
 * rows, so it does not depend on a row remembering it.
 *
 * `peer` is NOT withheld: the sub-thread has it exactly where its row has it (`ask`
 * of `c4s-tools` in `chat` and `codebase_chat`, none in `code_reader`). A
 * consultation acts only at the peer, and a resumed node repeats it in a fresh
 * sub-thread at the cost of one more consultation thread at the peer, without
 * changing the run's state (M66 `8icfbtzp`).
 */
export const WORKFLOW_STEP_WITHHELD_CLASSES: readonly OperationClass[] = ['transagent', 'runs'];

/**
 * 2.1.128 (L15 `6jkqb2h4`, M44 `3f5ej79s`) — `Grupy wbudowane` as the groups the
 * row KEEPS: `[]` for `—` (the core only), else the row's enumeration. This is the
 * registry's only input to the turn's group policy, which M05 (`tpyeltwu`) composes
 * with the project's file-access setting and plan mode.
 */
export function rowKeptGroups(row: ContextTypeRow): KeepableGroup[] {
  const posture = row.builtinGroups;
  if (posture === 'none') return [];
  return [...new Set(posture)];
}

/**
 * `Postura` (M44 `3f5ej79s`) — whether the thread flag binds: a pinned posture
 * forces its value every turn, an unavailable one means plan mode is off.
 */
export function effectivePlanMode(row: ContextTypeRow, threadPlanMode: boolean): boolean {
  switch (row.posture.kind) {
    case 'pinned':
      return row.posture.planMode;
    case 'unavailable':
      return false;
    default:
      return threadPlanMode;
  }
}

/**
 * 2.1.89 (dto `chat-thread` `planPosture`) — the row's `Postura` as the client
 * reads it: `tracks` (follows the thread flag), `pinned`, `unavailable`.
 */
export function planPostureOf(row: ContextTypeRow): ChatPlanPosture {
  switch (row.posture.kind) {
    case 'pinned':
      return 'pinned';
    case 'unavailable':
      return 'unavailable';
    default:
      return 'tracks';
  }
}

/** The code of the refusal below (M05 `yazwev1g`). */
export const PLAN_MODE_UNAVAILABLE = 'PLAN_MODE_UNAVAILABLE';

/**
 * 2.1.89 (M05 `yazwev1g`, M44 `zvy49ysg`) — posture `niedostępna` refuses plan
 * mode on input: `planMode: true` for a thread of such a value — a turn, a thread
 * change, a fresh transagent child — is `PLAN_MODE_UNAVAILABLE` (400), and the
 * flag is not written. `false`/absent always passes. Values the code map does not
 * know pass here; they are refused by their own guard.
 */
/**
 * The row of a stored or requested value (an arbitrary string); `undefined` for a value the registry does not know.
 *
 * M44 (`3f5ej79s`, "Wątek bez wartości rejestru"): a `workflow` thread stores
 * `context_type` NULL and has no row — NULL is not a key of the registry, so it
 * reads `undefined` here, and the registry gains neither a row nor a column for
 * it. A consumer that branches on the discriminator outside a turn checks the
 * thread's kind first (`ChatThread.kind`) and only then reaches for the row.
 */
export function rowOfValue(raw: string | null): ContextTypeRow | undefined {
  if (raw === null) return undefined;
  return Object.prototype.hasOwnProperty.call(CONTEXT_TYPE_REGISTRY, raw)
    ? (CONTEXT_TYPE_REGISTRY as Record<string, ContextTypeRow>)[raw]
    : undefined;
}

export function assertPlanModeAvailable(contextType: string, planMode: boolean | undefined): void {
  if (planMode !== true) return;
  const row = rowOfValue(contextType);
  if (row && row.posture.kind === 'unavailable') {
    throw new DomainError(
      PLAN_MODE_UNAVAILABLE,
      `plan mode is unavailable in a '${contextType}' thread: ${row.posture.reason}`,
      'send planMode: false (or omit it); this context type has no plan mode',
    );
  }
}

export const CONTEXT_TYPE_REGISTRY_INVALID = 'CONTEXT_TYPE_REGISTRY_INVALID';

/**
 * 2.1.121 (L15 `6jkqb2h4`) — what is wrong with a row's `Wiążący skill`, or null.
 * The declaration is mandatory: a row without it, with an unknown source, a host
 * skill without a slug or `—` without a reason does not pass.
 */
export function bindingSkillProblem(row: ContextTypeRow): string | null {
  const decl = (row as { bindingSkill?: unknown }).bindingSkill as { kind?: unknown; slug?: unknown; reason?: unknown } | undefined;
  if (!decl || typeof decl !== 'object') return 'declares no binding skill (column `Wiążący skill` is mandatory)';
  switch (decl.kind) {
    case 'writing-style':
      return null;
    case 'host-skill':
      return typeof decl.slug === 'string' && decl.slug.trim() !== ''
        ? null
        : 'declares a host binding skill without a slug';
    case 'none':
      return typeof decl.reason === 'string' && decl.reason.trim() !== ''
        ? null
        : 'declares no binding skill (`—`) without a reason';
    default:
      return `declares an unknown binding-skill source "${String(decl.kind)}"`;
  }
}

/**
 * 2.1.176 (L15 `6jkqb2h4`) — what is wrong with a row's `Wątek` anchoring, or null.
 * Next to a named column the row declares `required` or `optional`; with `—` it
 * declares nothing more.
 */
export function threadAnchoringProblem(row: ContextTypeRow): string | null {
  const anchoring = (row as { threadAnchoring?: unknown }).threadAnchoring;
  if (row.threadArtifact === null) {
    return anchoring === null || anchoring === undefined
      ? null
      : 'declares a thread anchoring without an artifact column (column `Wątek` is `—`)';
  }
  return anchoring === 'required' || anchoring === 'optional'
    ? null
    : `names the artifact column "${row.threadArtifact}" without declaring its anchoring (required or optional)`;
}

export class ContextTypeRegistryError extends Error {
  readonly code = CONTEXT_TYPE_REGISTRY_INVALID;
  constructor(
    readonly projectType: string,
    message: string,
  ) {
    super(`${CONTEXT_TYPE_REGISTRY_INVALID}: project type "${projectType}": ${message}`);
    this.name = 'ContextTypeRegistryError';
  }
}

/**
 * M44 `8rnqx0vu` — the start-up check. For the capability set of every project
 * type: exactly one value with `default`; at most one with `consultation`; that
 * one has a pinned or unavailable posture (2.1.151: it may name the consultation
 * server — the peer-turn profile gate cuts `peer`) (2.1.96: its `Klasy operacji` are no longer checked here — the peer-turn
 * profile gate narrows them at run time); every `own` composition names an existing
 * recipe; a value whose `Subagent` is not `—` keeps the `delegation` group in
 * its `Grupy wbudowane`, and a value with `Subagent: —` does not keep it
 * (2.1.128); a value with `Subagenci pluginów: przyjmuje` brings a subagent
 * (M45 `uomqh1pu`); every row declares its `Wiążący skill` (2.1.121, L15 `6jkqb2h4`) —
 * one of the three sources, a host skill with its slug, `—` with its reason.
 * These are construction invariants, not acceptance criteria — a user
 * cannot trigger them — so a violation stops the host.
 *
 * 2.1.128 (M45 `uomqh1pu`) — with `builtinSubagentNames` given, a row whose
 * `Subagent` names a definition outside the host's built-in map is a program
 * error and stops the host too. The names are passed in, not imported:
 * `chat-context.ts` (which owns `BUILTIN_SUBAGENTS`) imports this module, so
 * reaching back for the map would close a cycle. The start-up call site passes
 * `Object.keys(BUILTIN_SUBAGENTS)`.
 */
export function validateContextTypeRegistry(
  projectTypes: ReadonlyArray<{ slug: string; capabilities: readonly string[] }>,
  rows: readonly ContextTypeRow[] = CONTEXT_TYPE_ROWS,
  builtinSubagentNames?: Iterable<string>,
): void {
  const knownSubagents = builtinSubagentNames ? new Set(builtinSubagentNames) : null;
  for (const type of projectTypes) {
    const caps = new Set(type.capabilities);
    const project = projectContextTypeRows(caps, rows);
    const defaults = project.filter((r) => r.entry.includes('default'));
    if (defaults.length !== 1) {
      throw new ContextTypeRegistryError(
        type.slug,
        `expected exactly one value with entry "default", found ${defaults.length} (${defaults.map((r) => r.value).join(', ') || 'none'})`,
      );
    }
    // 2.1.176 (M10 `85oghrzh`, „Gwarancja”): a type with `plans` has a value with
    // `Wejście: domyślny` whose `Wątek` carries `chat_thread.plan_path`.
    if (caps.has('plans') && planCarrierRowOf(project) === null) {
      throw new ContextTypeRegistryError(
        type.slug,
        `has the capability "plans" but its default value (${defaults[0]!.value}) does not carry "${PLAN_THREAD_COLUMN}" in its thread column — a plan would have no carrier thread`,
      );
    }
    const consultations = project.filter((r) => r.entry.includes('consultation'));
    if (consultations.length > 1) {
      throw new ContextTypeRegistryError(
        type.slug,
        `expected at most one value with entry "consultation", found ${consultations.map((r) => r.value).join(', ')}`,
      );
    }
    // 2.1.96: no check of the consultation value's `Klasy operacji` — a peer turn's
    // classes are narrowed at run time by the profile gate (`turnOperationClasses`).
    // 2.1.151 (M74 `t6h0l0p3`): a consultation value MAY name the consultation
    // server (`codebase_chat` does, for its turns outside a peer turn) — the peer-turn
    // profile gate cuts `peer`, which is the one blocking mechanism of a consultation
    // chain (M44 `3f5ej79s`). What the check keeps is the posture.
    for (const row of consultations) {
      if (row.posture.kind === 'follow-thread') {
        throw new ContextTypeRegistryError(
          type.slug,
          `consultation value "${row.value}" has a posture that follows the thread flag; it must be pinned or unavailable`,
        );
      }
      // 2.1.193 (M44 `8rnqx0vu`): a value with `Wejście: konsultacja` has
      // `Subagenci pluginów: nie przyjmuje` — a consultation turn takes no plugin
      // subagent contribution, even when the row brings a subagent of its own.
      if (row.pluginSubagents !== 'rejects') {
        throw new ContextTypeRegistryError(
          type.slug,
          `consultation value "${row.value}" accepts plugin subagents; a consultation value must reject plugin subagents`,
        );
      }
    }
    for (const row of project) {
      const decl = row.promptComposition;
      if (decl !== 'default' && (!Array.isArray(decl.own) || decl.own.length === 0)) {
        throw new ContextTypeRegistryError(type.slug, `value "${row.value}" declares an own composition with no recipe`);
      }
      const keepsDelegation = rowKeptGroups(row).includes('delegation');
      const bindingProblem = bindingSkillProblem(row);
      if (bindingProblem) throw new ContextTypeRegistryError(type.slug, `value "${row.value}" ${bindingProblem}`);
      const anchoringProblem = threadAnchoringProblem(row);
      if (anchoringProblem) throw new ContextTypeRegistryError(type.slug, `value "${row.value}" ${anchoringProblem}`);
      if (row.subagent !== null && !keepsDelegation) {
        throw new ContextTypeRegistryError(
          type.slug,
          `value "${row.value}" injects subagent "${row.subagent}" but its built-in groups do not keep "delegation"; a row with a subagent must keep the delegation group`,
        );
      }
      if (row.subagent === null && keepsDelegation) {
        throw new ContextTypeRegistryError(
          type.slug,
          `value "${row.value}" keeps "delegation" but injects no subagent; a row without a subagent must not keep the delegation group`,
        );
      }
      // M45 `uomqh1pu`: a row that accepts plugin subagents must bring a subagent of its
      // own, so a turn that takes a plugin contribution always has the spawning tool.
      if (row.pluginSubagents !== 'accepts' && row.pluginSubagents !== 'rejects') {
        throw new ContextTypeRegistryError(
          type.slug,
          `value "${row.value}" does not declare its "Subagenci pluginów" column; expected "accepts" or "rejects"`,
        );
      }
      if (row.pluginSubagents === 'accepts' && row.subagent === null) {
        throw new ContextTypeRegistryError(
          type.slug,
          `value "${row.value}" accepts plugin subagents but injects no subagent; a row without a subagent must reject plugin subagents`,
        );
      }
      if (knownSubagents && row.subagent !== null && !knownSubagents.has(row.subagent)) {
        throw new ContextTypeRegistryError(
          type.slug,
          `value "${row.value}" names subagent "${row.subagent}", which is not a built-in definition of the host (known: ${[...knownSubagents].join(', ') || 'none'})`,
        );
      }
    }
  }
}
