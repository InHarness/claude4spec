/**
 * 2.2.8 (M77 `tz2eshcu`, `gbqgqnm6`, `v11xnvt3`, `n9aokqj2`; criterion 2.7-09) —
 * the accessor the callers of the access evaluation use: an
 * {@link AccessEvaluator} bound to ONE project (its id, its Capability Model,
 * its type's modes toward others, its project directory).
 *
 * The relation lives in the source project's own config (`config.access`,
 * M77 `tz2eshcu`) and only the user changes it — the feature cards and the
 * project config write (`PATCH /api/config`), M77 `gbqgqnm6`. A change must
 * reach the next call of an operation in a thread already running, so:
 *
 *  - a CALL (levels 1–5, `evaluateCall`) reads `config.access` from the
 *    project's CURRENT config at every call (by default `readConfig(cwd)`, the
 *    same reader `GET /api/config` uses after a `PATCH`), never a snapshot
 *    taken when the thread, the turn or the evaluator was made;
 *  - PRESENCE (levels 1, 4, 5, `evaluatePresence` / `targetParamDeclared` /
 *    `companionPresent`) never reads the relation at all, so the tool set and
 *    the declarations of target parameters stay constant for the whole thread
 *    (M77 `n9aokqj2`): a change of the relation changes only a call's result.
 */

import { readConfig } from '../config.js';
import type { AccessConfig } from '../config.js';
import type { CellAction, CellMode } from '../../shared/project-types.js';
import type { OperationTarget } from '../operations/catalog.js';
import type { OperationCell } from '../operations/operation-cells.js';
import { hostProjectTypeRegistry } from '../project-types/registry.js';
import type { RowCells } from '../services/context-types/row.js';
import type { TurnCellFilter } from './turn-modifiers.js';
import {
  companionPresent,
  evaluateAccess,
  evaluateOperationCall,
  targetParamDeclared,
  toolPresent,
} from './evaluate.js';
import type {
  AccessDecision,
  AccessSource,
  AccessToward,
  AccessTurnContext,
  EvaluateAccessInput,
  TargetLevelCheck,
} from './evaluate.js';

/** What the evaluator needs of a project context (a `ProjectContext` satisfies it). */
export interface AccessProjectBinding {
  readonly projectId: string;
  /** The project's directory — where its config file is read from. */
  readonly cwd: string;
  /** The project's type slug — its modes toward others come from the type registry. */
  readonly projectType: string;
  /** The project's Capability Model. */
  readonly capabilities: ReadonlySet<string>;
}

export interface AccessEvaluatorOptions {
  /**
   * The type's modes toward others; default the host type registry's entry of
   * `projectType` (an unknown type has none, so every cell toward others is `none`).
   */
  readonly others?: Readonly<Record<string, CellMode>>;
  /**
   * Reads the project's CURRENT relation; called once per evaluated call.
   * Default: `readConfig(cwd).access` — the config `PATCH /api/config` writes.
   */
  readonly readAccess?: () => AccessConfig | undefined;
}

/** The turn as the evaluator sees it: row cells, level-5 filter, level-3 hook, operation records. */
export interface AccessTurnState {
  readonly row: RowCells | null;
  readonly modifiers: TurnCellFilter | null;
  readonly targetCheck?: TargetLevelCheck;
  /** The operation records; default `OPERATION_CELLS`. */
  readonly cells?: Readonly<Record<string, OperationCell>>;
}

/** The access accessor of one project (M77 `n9aokqj2`): presence without the relation, calls over the live relation. */
export interface AccessEvaluator {
  readonly projectId: string;
  /** Is the tool of `operation` in the turn? Levels 1, 4, 5 — the relation is never read. */
  evaluatePresence(operation: string, turn: AccessTurnState): boolean;
  /** Is the target parameter `element` of `operation` declared? Levels 1, 4, 5 toward others. */
  targetParamDeclared(operation: string, element: OperationTarget, turn: AccessTurnState): boolean;
  /** Is the companion `operation` in the turn? */
  companionPresent(operation: string, turn: AccessTurnState): boolean;
  /** A call of `operation` with `args`: levels 1–5 per target parameter, over the relation as it is NOW. */
  evaluateCall(operation: string, args: Readonly<Record<string, unknown>>, turn: AccessTurnState): AccessDecision;
  /** One triple in call mode (no operation record), over the relation as it is NOW. */
  evaluateCellCall(input: {
    readonly toward: AccessToward;
    readonly subject: string;
    readonly action: CellAction;
    readonly operation?: string;
    readonly towarzyszy?: string | null;
    readonly turn: AccessTurnState;
  }): AccessDecision;
}

function typeOthers(projectType: string): Readonly<Record<string, CellMode>> {
  return hostProjectTypeRegistry().get(projectType)?.capabilities.others ?? {};
}

/**
 * The evaluator bound to a project. Holds no copy of the relation: every call
 * reads it anew through `readAccess`; presence works on a source without one.
 */
export function createAccessEvaluator(project: AccessProjectBinding, options: AccessEvaluatorOptions = {}): AccessEvaluator {
  const others = options.others ?? typeOthers(project.projectType);
  const readAccess = options.readAccess ?? (() => readConfig(project.cwd).access);
  // Presence: levels 1, 4, 5 — no relation in the source, so none can be read.
  const presenceSource: AccessSource = { id: project.projectId, capabilities: project.capabilities, others };
  const callSource = (): AccessSource => ({ ...presenceSource, access: readAccess() });

  const presenceCtx = (turn: AccessTurnState): AccessTurnContext => ({ ...turn, source: presenceSource });
  const callCtx = (turn: AccessTurnState): AccessTurnContext => ({ ...turn, source: callSource() });

  return {
    projectId: project.projectId,
    evaluatePresence: (operation, turn) => toolPresent(operation, presenceCtx(turn)),
    targetParamDeclared: (operation, element, turn) => targetParamDeclared(operation, element, presenceCtx(turn)),
    companionPresent: (operation, turn) => companionPresent(operation, presenceCtx(turn)),
    evaluateCall: (operation, args, turn) => evaluateOperationCall(operation, args, callCtx(turn)),
    evaluateCellCall: ({ toward, subject, action, operation, towarzyszy, turn }) => {
      const input: EvaluateAccessInput = {
        source: callSource(),
        toward,
        subject,
        action,
        operation,
        towarzyszy,
        row: turn.row,
        modifiers: turn.modifiers,
        mode: 'call',
        targetCheck: turn.targetCheck,
      };
      return evaluateAccess(input);
    },
  };
}
