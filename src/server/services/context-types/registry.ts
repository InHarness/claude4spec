/**
 * 2.1.88 (M44 `k3gkrn09`, `tug9fzdn`, `8rnqx0vu`) — the context-type registry as a
 * code map of the rows the owner modules contribute, the project registry derived
 * from it, and the start-up validation of its invariants.
 */

import type { ChatContextType, ChatPlanPosture } from '../../../shared/entities.js';
import { DomainError } from '../tags.js';
import { CHAT_ROW } from './rows/chat.js';
import { CODE_READER_ROW } from './rows/code-reader.js';
import { CODEBASE_CHAT_ROW } from './rows/codebase-chat.js';
import { BRIEF_IMPLEMENTATION_ROW } from './rows/brief-implementation.js';
import { PAGES_READER_ROW } from './rows/pages-reader.js';
import { PATCH_ROW } from './rows/patch.js';
import { WORKFLOW_EDITOR_ROW } from './rows/workflow-editor.js';
import { builtinGroupOf, rowCells, rowRequires, type Cell, type ContextTypeRow, type KeepableGroup } from './row.js';
import { typeItemsOf } from '../../project-types/registry.js';
import { CELL_ACTIONS, type ProjectTypeCapabilities } from '../../../shared/project-types.js';
import { hostCapabilityRegistry, type CapabilityRegistry } from '../../project-types/capabilities.js';
import { cellCovers } from '../../access/turn-modifiers.js';
import { libraryGroupCatalog, type BuiltinGroupCatalog } from './group-catalog.js';

/**
 * The consultation server (M11). 2.2.8 (M44 `sf7rtxwi`): a consultation chain is
 * blocked by the consultation-turn modifier, which subtracts
 * `consultations:dispatch`.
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
 * M44 `tug9fzdn` — the project registry: the rows whose `Wymaga` (the
 * contributing module's requirements plus the row's own `requires`, subjects and
 * switches only) the project's Capability Model meets. A value is absent when the
 * project lacks a required subject or switch; it does not exist in that project.
 */
export function projectContextTypeRows(
  capabilities: CapabilitySet = EVERY_CAPABILITY,
  rows: readonly ContextTypeRow[] = CONTEXT_TYPE_ROWS,
): ContextTypeRow[] {
  return rows.filter((row) => rowRequires(row).every((c) => capabilities.has(c)));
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

/** The subject a cell names: the part before its action (`briefs:write` → `briefs`, `*:read` → `*`). */
function cellSubject(cell: Cell): string {
  const at = cell.lastIndexOf(':');
  return at < 0 ? cell : cell.slice(0, at);
}

/**
 * 2.2.8 (M36 `m36bind01`, brief §6) — the row a pin of a subject's artifact
 * founds its thread with, read from the row cells and nothing else: a value
 * pins the artifact of a subject it has in `self` (named, or under `*`), and
 * its `Wątek` column (`threadArtifact`) names that subject's `chat_thread`
 * column. No context type is taken from an artifact entry. The first such row
 * in registry order; `null` when no value of the registry pins the subject.
 */
export function pinRowOf(
  rows: readonly ContextTypeRow[],
  subject: string,
  column: NonNullable<ContextTypeRow['threadArtifact']>,
): ContextTypeRow | null {
  return (
    rows.find(
      (r) =>
        r.threadArtifact === column &&
        rowCells(r).self.some((cell) => {
          const s = cellSubject(cell);
          return s === subject || s === '*';
        }),
    ) ?? null
  );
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

/**
 * 2.2.8 (brief §3.1) — does the row's `self` (with the base cells) pass the
 * concrete cell `przedmiot:dzialanie`? A row-level question, before any turn
 * modifier; the turn's own decision is the cell filter's
 * (`services/turn-mcp-servers.ts`).
 */
export function rowSelfPasses(
  row: Pick<ContextTypeRow, 'cells'>,
  przedmiot: string,
  dzialanie: 'read' | 'write' | 'dispatch',
): boolean {
  return rowCells(row).self.some((c) => cellCovers(c, { przedmiot, dzialanie }));
}

/**
 * 2.1.128 (L15 `6jkqb2h4`, M44 `3f5ej79s`) — `Grupy wbudowane` as the groups the
 * row KEEPS: `[]` for `—` (the core only), else the group of each position of the
 * row's enumeration (2.2.41: restorations are not read here). This is the
 * registry's only input to the turn's group policy, which M05 (`tpyeltwu`) composes
 * with the project's file-access setting and plan mode.
 */
export function rowKeptGroups(row: ContextTypeRow): KeepableGroup[] {
  const posture = row.builtinGroups;
  if (posture === 'none') return [];
  return [...new Set(posture.map(builtinGroupOf))];
}

/**
 * 2.2.41 (L15 `6jkqb2h4`, M44 `3f5ej79s`) — the row's restorations
 * (`przywrócenia`): the identifiers it names next to a kept group the file scope
 * hides, deduplicated, in the row's order. `[]` for `—` and for a row whose
 * positions are plain groups. The turn hands them to the library in
 * `autoApproveTools`; a restoration undoes hiding only, never removal.
 */
export function rowRestoredTools(row: ContextTypeRow): string[] {
  const posture = row.builtinGroups;
  if (posture === 'none') return [];
  return [...new Set(posture.flatMap((entry) => (typeof entry === 'string' ? [] : entry.restores)))];
}

/**
 * 2.2.41 (M44 `8rnqx0vu`, L15 `6jkqb2h4`) — what is wrong with a row's
 * `Grupy wbudowane` against the library's group catalog, or null:
 *  - a kept group the file scope hides without at least one restored identifier
 *    next to it;
 *  - a restored identifier that does not belong, by the catalog, to the HIDDEN
 *    group it stands next to — so a restoration next to a group the scope does
 *    not hide is refused too (restorations exist for hidden groups only);
 *  - a restoration without a reason.
 * Names no group and no tool: which group the scope hides and what belongs to
 * it is the catalog's answer.
 */
export function rowRestorationsProblem(row: ContextTypeRow, catalog: BuiltinGroupCatalog): string | null {
  const posture = row.builtinGroups;
  if (posture === 'none') return null;
  const restoresOf = new Map<string, string[]>();
  for (const entry of posture) {
    const group = builtinGroupOf(entry);
    const restores = restoresOf.get(group) ?? [];
    if (typeof entry !== 'string') {
      if (typeof entry.reason !== 'string' || entry.reason.trim() === '') {
        return `keeps the built-in group "${group}" with restorations but without a reason`;
      }
      restores.push(...entry.restores);
    }
    restoresOf.set(group, restores);
  }
  for (const [group, restores] of restoresOf) {
    const hidden = catalog.hiddenByFileScope(group);
    if (hidden && restores.length === 0) {
      return `keeps the built-in group "${group}", which the file scope hides, without naming a restored identifier next to it`;
    }
    if (!hidden && restores.length > 0) {
      return `restores ${restores.map((t) => `"${t}"`).join(', ')} next to the built-in group "${group}", which the file scope does not hide; restorations stand only next to a hidden group`;
    }
    const members = new Set(catalog.membersOf(group));
    const foreign = restores.find((t) => !members.has(t));
    if (foreign !== undefined) {
      return `restores "${foreign}" next to the built-in group "${group}", but the library's group catalog does not place it in that group`;
    }
  }
  return null;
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

/**
 * 2.2.8 (M44 `8rnqx0vu`, M77 `v7127atc`) — what is wrong with one cell of a
 * row's `self` / `others`, or null: the cell is `subject:action`, the subject a
 * declared subject or `*`, the action `read`, `write`, `dispatch` or `*`.
 */
export function cellProblem(cell: unknown, vocabulary: CapabilityRegistry): string | null {
  if (typeof cell !== 'string') return `has a cell that is not a string (${String(cell)})`;
  const sep = cell.lastIndexOf(':');
  if (sep <= 0 || sep === cell.length - 1) return `has the cell "${cell}", which is not "subject:action"`;
  const subject = cell.slice(0, sep);
  const action = cell.slice(sep + 1);
  if (subject !== '*' && !vocabulary.isSubject(subject)) {
    return `has the cell "${cell}", whose subject "${subject}" is not a declared subject`;
  }
  if (action !== '*' && !(CELL_ACTIONS as readonly string[]).includes(action)) {
    return `has the cell "${cell}", whose action "${action}" is not read, write or dispatch`;
  }
  return null;
}

/**
 * 2.2.8 (M44 `8rnqx0vu`, brief §3.4) — what is wrong with a row's cells,
 * `except` and `Wymaga`, or null. `operationNames` (when given) is the set of
 * catalog operations an `except` entry may name.
 */
export function rowCellsProblem(
  row: ContextTypeRow,
  vocabulary: CapabilityRegistry,
  operationNames: ReadonlySet<string> | null,
): string | null {
  const cells = (row as { cells?: unknown }).cells as
    | { self?: unknown; others?: unknown; except?: unknown }
    | undefined;
  if (!cells || typeof cells !== 'object') return 'declares no cells (self, others, except)';
  for (const side of ['self', 'others'] as const) {
    const list = cells[side];
    if (!Array.isArray(list)) return `declares no "${side}" cell list`;
    for (const cell of list) {
      const problem = cellProblem(cell, vocabulary);
      if (problem) return `${problem} in "${side}"`;
    }
  }
  if (!Array.isArray(cells.except)) return 'declares no "except" list';
  for (const entry of cells.except as Array<{ operation?: unknown; reason?: unknown }>) {
    const operation = entry?.operation;
    if (typeof operation !== 'string' || operation.trim() === '') return 'has an "except" entry without an operation';
    if (operationNames && !operationNames.has(operation)) {
      return `has the "except" entry "${operation}", which is not an operation of the catalog`;
    }
    if (typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      return `has the "except" entry "${operation}" without a reason`;
    }
  }
  for (const r of rowRequires(row)) {
    const item = vocabulary.get(r);
    if (!item) return `requires "${r}", which is neither a declared subject nor a switch`;
    if (item.inEveryType) return `requires "${r}", a subject in every type — never a requirement`;
  }
  return null;
}

const passes = (list: readonly Cell[], przedmiot: string, dzialanie: 'read' | 'write' | 'dispatch'): boolean =>
  list.some((c) => cellCovers(c, { przedmiot, dzialanie }));

/**
 * 2.2.8 (M44 `8rnqx0vu`) — the two warnings of the start-up check (logged,
 * never thrown): `self` passes no cell of a subject the value requires, and a
 * row passes `entities:write` without `pages:write` (label operations rewrite
 * attributes in pages, so the value gets an effect its cells do not state).
 */
export function rowCellsWarnings(row: ContextTypeRow, vocabulary: CapabilityRegistry): string[] {
  const warnings: string[] = [];
  const cells = rowCells(row);
  for (const r of rowRequires(row)) {
    if (!vocabulary.isSubject(r)) continue;
    const subjectOf = (c: Cell): string => c.slice(0, c.lastIndexOf(':'));
    if (!cells.self.some((c) => subjectOf(c) === '*' || subjectOf(c) === r)) {
      warnings.push(`value "${row.value}" requires the subject "${r}" but its "self" passes no cell of it`);
    }
  }
  for (const side of ['self', 'others'] as const) {
    if (passes(cells[side], 'entities', 'write') && !passes(cells[side], 'pages', 'write')) {
      warnings.push(
        `value "${row.value}" passes "entities:write" without "pages:write" in "${side}"; label operations rewrite attributes in pages, an effect its cells do not state`,
      );
    }
  }
  return warnings;
}

/** 2.2.8 (brief §3.4) — what the start-up check reads beyond the rows. */
export interface ContextTypeRegistryCheckOptions {
  /**
   * The catalog operations an `except` entry may name. Passed in, not imported:
   * the catalog is seeded by `registerCoreOperations()`, whose import graph is
   * wide; the start-up call site passes `CATALOG.list().map((op) => op.name)`.
   * Absent: `except` entries are checked for a name and a reason only.
   */
  operationNames?: Iterable<string>;
  /** The subject + switch vocabulary; default: the host's. */
  vocabulary?: CapabilityRegistry;
  /** Where the warnings go; default: `console.warn`. */
  warn?: (message: string) => void;
  /**
   * 2.2.41 (M44 `8rnqx0vu`) — the library's group catalog the restorations are
   * checked against (hidden set + membership); default: the running library's
   * ({@link libraryGroupCatalog}).
   */
  groupCatalog?: BuiltinGroupCatalog;
}

export class ContextTypeRegistryError extends Error {
  readonly code = CONTEXT_TYPE_REGISTRY_INVALID;
  constructor(
    /** The project type whose registry fails; `null` for a check of a row on its own (cells, `except`, `Wymaga`). */
    readonly projectType: string | null,
    message: string,
  ) {
    super(
      projectType === null
        ? `${CONTEXT_TYPE_REGISTRY_INVALID}: ${message}`
        : `${CONTEXT_TYPE_REGISTRY_INVALID}: project type "${projectType}": ${message}`,
    );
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
 * one of the three sources, a host skill with its slug, `—` with its reason;
 * the consultation value rejects plugin subagents (2.1.193) and has its
 * background tasks disabled (2.2.18, M44 `haoz3kd0`).
 * These are construction invariants, not acceptance criteria — a user
 * cannot trigger them — so a violation stops the host.
 *
 * 2.1.128 (M45 `uomqh1pu`) — with `builtinSubagentNames` given, a row whose
 * `Subagent` names a definition outside the host's built-in map is a program
 * error and stops the host too. The names are passed in, not imported:
 * `chat-context.ts` (which owns `BUILTIN_SUBAGENTS`) imports this module, so
 * reaching back for the map would close a cycle. The start-up call site passes
 * `Object.keys(BUILTIN_SUBAGENTS)`.
 *
 * 2.2.8 (M44 `8rnqx0vu`, M77 `v7127atc`, brief §3.4) — every row, before the
 * per-type checks: each cell of `self` and `others` names a declared subject
 * (or `*`) and `read` / `write` / `dispatch` (or `*`); each `except` entry names
 * an operation of the catalog (`options.operationNames`) and has a reason;
 * `Wymaga` names only subjects and switches, never a subject in every type
 * ({@link rowCellsProblem}). Two cases are warnings, logged and not thrown
 * ({@link rowCellsWarnings}).
 *
 * 2.2.41 (M44 `8rnqx0vu`, L15 `6jkqb2h4`) — every row, too: a kept group the
 * file scope hides names at least one restored identifier next to it, and each
 * restored identifier belongs, by the library's group catalog
 * (`options.groupCatalog`, default the running library's), to the hidden group
 * it stands next to; a restoration has a reason ({@link rowRestorationsProblem}).
 */
export function validateContextTypeRegistry(
  /** 2.2.8: type entries — their `capabilities.subjects` + `capabilities.switches`. */
  projectTypes: ReadonlyArray<{
    slug: string;
    capabilities: Pick<ProjectTypeCapabilities, 'subjects' | 'switches'>;
  }>,
  rows: readonly ContextTypeRow[] = CONTEXT_TYPE_ROWS,
  builtinSubagentNames?: Iterable<string>,
  options: ContextTypeRegistryCheckOptions = {},
): void {
  const knownSubagents = builtinSubagentNames ? new Set(builtinSubagentNames) : null;
  const vocabulary = options.vocabulary ?? hostCapabilityRegistry();
  const operationNames = options.operationNames ? new Set(options.operationNames) : null;
  const warn = options.warn ?? ((message: string) => console.warn(`[context-types] ${message}`));
  // 2.2.8 (M44 `8rnqx0vu`, M77 `v7127atc`, brief §3.4): cells, `except` and
  // `Wymaga` of every row, whatever project type holds it — a row whose `Wymaga`
  // names a subject in every type or an unknown name is in no type's registry,
  // and would otherwise escape the check. Warnings are logged once per row.
  for (const row of rows) {
    const cellsProblem = rowCellsProblem(row, vocabulary, operationNames);
    if (cellsProblem) throw new ContextTypeRegistryError(null, `value "${row.value}" ${cellsProblem}`);
  }
  // 2.2.41 (M44 `8rnqx0vu`, L15 `6jkqb2h4`): a kept group the file scope hides
  // carries at least one restoration, and every restored identifier belongs, by
  // the library's group catalog, to the hidden group it stands next to.
  const groupCatalog = options.groupCatalog ?? libraryGroupCatalog();
  for (const row of rows) {
    const restorationsProblem = rowRestorationsProblem(row, groupCatalog);
    if (restorationsProblem) throw new ContextTypeRegistryError(null, `value "${row.value}" ${restorationsProblem}`);
  }
  for (const row of rows) {
    for (const message of rowCellsWarnings(row, vocabulary)) warn(message);
  }
  for (const type of projectTypes) {
    const caps = new Set<string>(typeItemsOf(type));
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
    // No check of the consultation value's cells: a consultation turn's cells are
    // narrowed at run time by the consultation-turn modifier (M44 `sf7rtxwi`),
    // which keeps only `*:read` and so cuts `consultations:dispatch` — the one
    // blocking mechanism of a consultation chain. What the check keeps is the
    // posture, the plugin subagents and the background tasks.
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
      // 2.2.18 (M44 `8rnqx0vu`, `haoz3kd0`; M05 `057mv7pz`): a value with
      // `Wejście: konsultacja` has `Zadania w tle: wyłączone` — the consultation
      // turn's switch is the row itself, not a case beyond it.
      if (row.backgroundTasks !== 'disabled') {
        throw new ContextTypeRegistryError(
          type.slug,
          `consultation value "${row.value}" allows background tasks; a consultation value must have them disabled`,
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
