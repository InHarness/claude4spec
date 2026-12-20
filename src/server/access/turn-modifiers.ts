/**
 * 2.2.8 (M44 `sf7rtxwi`, M77 `v11xnvt3`, brief §3.3), 2.2.18 (M72 `0n2vkgtm`,
 * brief §3.2) — the turn modifiers: the
 * host's fixed filters, level 5 of the access evaluation. They act after the
 * row (level 4), towards this project and towards others alike, and they only
 * narrow — no modifier ever admits a cell the row does not have.
 *
 * | Modifier             | When                                             | Filter |
 * | -------------------- | ------------------------------------------------ | ------ |
 * | plan mode            | the turn's effective plan mode (pinned posture or thread flag, `effectivePlanMode`) | keeps `*:read`, `plans:write`, `consultations:dispatch`, `threads:dispatch` |
 * | consultation turn    | a thread opened with the entry `consultation`    | keeps `*:read` |
 * | workflow sub-thread  | a thread with `workflow_step_pin`                | subtracts `workflow:dispatch`, `workflow-runs:dispatch`, `remote-runs:dispatch`; `threads:dispatch` only when the node has `enableTransagent: false` |
 * | delegated thread     | a thread with `delegated_by`, every turn (also later user turns) | subtracts `threads:dispatch`, `workflow:dispatch`, `workflow-runs:dispatch`, `remote-runs:dispatch` |
 *
 * The workflow sub-thread starts no runs and no Remote Runs: the run's
 * orchestrator is the workflow graph. It dispatches turns by the
 * `enableTransagent` field of its `context-agent` node, carried by the step
 * pin: at `false` the modifier subtracts `threads:dispatch` too; with the field
 * absent or `true` the value's row and the access evaluation toward the target
 * decide, as in any other turn. A delegated thread dispatches nothing — also
 * one delegated from a workflow sub-thread, which is an ordinary delegated
 * thread (no parent, `delegated_by` naming the sub-thread): depth 1.
 *
 * `threads:dispatch` survives plan mode only for a dispatch of a turn in plan
 * mode; that per-call condition stays with the operation's owner, which keeps
 * refusing any other call with `PLAN_MODE_DELEGATION_DENIED` (M43 `j9aeyfam`).
 * 2.2.18 (M44 `sf7rtxwi`, M11 `c9fiknse`): the consultation turn answers a
 * question and leaves nothing behind at the peer — its filter lets no write
 * through, a plan or a brief included. It cuts `consultations:dispatch` too: it
 * is the only stop of a consultation chain. A delegated thread inherits nothing from its caller but
 * plan mode — which reaches this module already folded into
 * `effectivePlanMode` of the delegated turn.
 *
 * Companion rule (M43 `1bym2p10`): an operation whose record names a dispatch
 * in `towarzyszy` follows that dispatch through the workflow sub-thread and
 * delegated-thread modifiers, but NOT through plan mode (in plan mode
 * `run_remote` goes, `get_run` stays) and not through the consultation turn;
 * there it is judged by its own cell.
 *
 * Pure: the access evaluation (level 5) and turn assembly share this one
 * function set. The external channel has no turn modifiers.
 */

import type { CellAction } from '../../shared/project-types.js';
import type { Cell, ContextTypeEntryPoint } from '../services/context-types/row.js';

/** The facts of a turn the modifiers depend on. */
export interface TurnModifierFacts {
  /** The turn's effective plan mode: `effectivePlanMode(row, thread.planMode)` (M44 `3f5ej79s`). */
  readonly effectivePlanMode: boolean;
  /** The thread was opened with the entry `consultation` (M05 `e16mpnq3`). */
  readonly consultationTurn: boolean;
  /** The thread carries a `workflow_step_pin`. */
  readonly workflowSubThread: boolean;
  /**
   * 2.2.18 (M72 `0n2vkgtm`): the step pin carries `enableTransagent: false` —
   * the node's sub-thread dispatches no turns. `false` off a workflow sub-thread.
   */
  readonly workflowSubThreadNoTransagent: boolean;
  /** The thread carries `delegated_by` (every turn of it, also later user turns). */
  readonly delegatedThread: boolean;
}

/** The raw thread/turn data the facts are read from. */
export interface TurnModifierInput {
  /** Already resolved through the row's posture (`effectivePlanMode` in `context-types/registry.ts`). */
  readonly effectivePlanMode: boolean;
  /** The entry the thread was opened with, when known. */
  readonly entry?: ContextTypeEntryPoint | null;
  /** The step pin; its `enableTransagent: false` is the node's „no turn dispatch” (M72 `0n2vkgtm`). */
  readonly workflowStepPin?: unknown;
  readonly delegatedBy?: string | null;
}

/** Reads the facts from the turn's data. */
export function turnModifierFacts(input: TurnModifierInput): TurnModifierFacts {
  const pin = input.workflowStepPin;
  return {
    effectivePlanMode: input.effectivePlanMode,
    consultationTurn: input.entry === 'consultation',
    workflowSubThread: pin != null,
    workflowSubThreadNoTransagent:
      pin != null && typeof pin === 'object' && (pin as { enableTransagent?: unknown }).enableTransagent === false,
    delegatedThread: input.delegatedBy != null,
  };
}

export type TurnModifierId = 'plan-mode' | 'consultation-turn' | 'workflow-sub-thread' | 'delegated-thread';

interface TurnModifierDef {
  readonly id: TurnModifierId;
  readonly active: (facts: TurnModifierFacts) => boolean;
  /** `keep`: only the listed cells pass; `subtract`: the listed cells are removed. */
  readonly kind: 'keep' | 'subtract';
  /** The listed cells, for the turn's facts (the workflow sub-thread's depend on its node). */
  readonly cells: (facts: TurnModifierFacts) => readonly Cell[];
  /** Does a companion operation follow its dispatch through this modifier? */
  readonly companionFollowsDispatch: boolean;
}

/** The cells the workflow sub-thread always subtracts: no runs, no Remote Runs (the graph orchestrates). */
export const NO_RUN_DISPATCH_CELLS: readonly Cell[] = ['workflow:dispatch', 'workflow-runs:dispatch', 'remote-runs:dispatch'];

/** The cells the delegated thread subtracts (depth 1), and the workflow sub-thread of a node with `enableTransagent: false`. */
export const NO_DISPATCH_CELLS: readonly Cell[] = ['threads:dispatch', ...NO_RUN_DISPATCH_CELLS];

const PLAN_MODE_CELLS: readonly Cell[] = ['*:read', 'plans:write', 'consultations:dispatch', 'threads:dispatch'];
/** 2.2.18 (M44 `sf7rtxwi`): a consultation turn is read-only — no plan, no brief. */
const CONSULTATION_CELLS: readonly Cell[] = ['*:read'];

/** The modifiers in a fixed order (the first refusing one is reported). */
export const TURN_MODIFIERS: readonly TurnModifierDef[] = [
  {
    id: 'plan-mode',
    active: (f) => f.effectivePlanMode,
    kind: 'keep',
    cells: () => PLAN_MODE_CELLS,
    companionFollowsDispatch: false,
  },
  {
    id: 'consultation-turn',
    active: (f) => f.consultationTurn,
    kind: 'keep',
    cells: () => CONSULTATION_CELLS,
    companionFollowsDispatch: false,
  },
  {
    id: 'workflow-sub-thread',
    active: (f) => f.workflowSubThread,
    kind: 'subtract',
    // 2.2.18 (M72 `0n2vkgtm`): `threads:dispatch` only for a node with `enableTransagent: false`.
    cells: (f) => (f.workflowSubThreadNoTransagent ? NO_DISPATCH_CELLS : NO_RUN_DISPATCH_CELLS),
    companionFollowsDispatch: true,
  },
  {
    id: 'delegated-thread',
    active: (f) => f.delegatedThread,
    kind: 'subtract',
    cells: () => NO_DISPATCH_CELLS,
    companionFollowsDispatch: true,
  },
];

/** The ids of the modifiers active in a turn, in {@link TURN_MODIFIERS} order. */
export function activeTurnModifiers(facts: TurnModifierFacts): TurnModifierId[] {
  return TURN_MODIFIERS.filter((m) => m.active(facts)).map((m) => m.id);
}

/** A concrete cell of an operation: its subject and action. */
export interface ConcreteCell {
  readonly przedmiot: string;
  readonly dzialanie: CellAction;
}

/** Does a (possibly wildcard) listed cell cover the concrete cell? */
export function cellCovers(listed: Cell, cell: ConcreteCell): boolean {
  const sep = listed.lastIndexOf(':');
  const subject = listed.slice(0, sep);
  const action = listed.slice(sep + 1);
  return (subject === '*' || subject === cell.przedmiot) && (action === '*' || action === cell.dzialanie);
}

function modifierAdmits(m: TurnModifierDef, facts: TurnModifierFacts, cell: ConcreteCell): boolean {
  const listed = m.cells(facts).some((c) => cellCovers(c, cell));
  return m.kind === 'keep' ? listed : !listed;
}

/**
 * The first active modifier that cuts the concrete cell, or `null` when all
 * active modifiers let it through.
 */
export function turnModifierCuttingCell(facts: TurnModifierFacts, cell: ConcreteCell): TurnModifierId | null {
  for (const m of TURN_MODIFIERS) {
    if (m.active(facts) && !modifierAdmits(m, facts, cell)) return m.id;
  }
  return null;
}

/** Does the concrete cell pass every active modifier of the turn? */
export function turnModifiersAdmitCell(facts: TurnModifierFacts, cell: ConcreteCell): boolean {
  return turnModifierCuttingCell(facts, cell) === null;
}

/** An operation as level 5 sees it: its cell and its companion dispatch (`towarzyszy`). */
export interface ModifiedOperation extends ConcreteCell {
  readonly towarzyszy?: string | null;
}

/**
 * The first active modifier that removes the operation from the turn, or
 * `null`. A companion (non-null `towarzyszy`) passes a modifier only when its
 * own cell passes it and — for the modifiers it follows its dispatch through
 * (workflow sub-thread, delegated thread) — when the dispatch's cell passes it
 * too. `lookupDispatch` resolves the companion's dispatch to its cell; an
 * unresolved dispatch leaves the companion judged by its own cell (the catalog
 * audit, `companion-not-dispatch`, reports such a record).
 */
export function turnModifierCuttingOperation(
  facts: TurnModifierFacts,
  op: ModifiedOperation,
  lookupDispatch: (name: string) => ConcreteCell | undefined,
): TurnModifierId | null {
  const dispatch = op.towarzyszy ? lookupDispatch(op.towarzyszy) : undefined;
  for (const m of TURN_MODIFIERS) {
    if (!m.active(facts)) continue;
    if (!modifierAdmits(m, facts, op)) return m.id;
    if (dispatch && m.companionFollowsDispatch && !modifierAdmits(m, facts, dispatch)) return m.id;
  }
  return null;
}

/** Does the operation pass every active modifier of the turn (companion rule included)? */
export function turnModifiersAdmitOperation(
  facts: TurnModifierFacts,
  op: ModifiedOperation,
  lookupDispatch: (name: string) => ConcreteCell | undefined,
): boolean {
  return turnModifierCuttingOperation(facts, op, lookupDispatch) === null;
}

/** The turn's level-5 filter, bound to its facts: what access evaluation and turn assembly call. */
export interface TurnCellFilter {
  readonly facts: TurnModifierFacts;
  readonly active: readonly TurnModifierId[];
  admitsCell(cell: ConcreteCell): boolean;
  admitsOperation(op: ModifiedOperation): boolean;
  /** The modifier refusing the operation, or `null` (for the refusal's details). */
  cuttingModifier(op: ModifiedOperation): TurnModifierId | null;
}

/** Builds the turn's cell filter from its facts. */
export function turnCellFilter(
  facts: TurnModifierFacts,
  lookupDispatch: (name: string) => ConcreteCell | undefined,
): TurnCellFilter {
  return {
    facts,
    active: activeTurnModifiers(facts),
    admitsCell: (cell) => turnModifiersAdmitCell(facts, cell),
    admitsOperation: (op) => turnModifiersAdmitOperation(facts, op, lookupDispatch),
    cuttingModifier: (op) => turnModifierCuttingOperation(facts, op, lookupDispatch),
  };
}
