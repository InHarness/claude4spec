/**
 * 2.2.8 (M77 `sk51nzdg`, `v11xnvt3`, `n9aokqj2`, `3wkpfj2n`, brief §2.4) — the
 * access evaluation: ONE function answers whether a triple target × subject ×
 * action passes. Every level only narrows; the first failing level is reported
 * with the one refusal `ACCESS_DENIED` (`access-denied.ts`).
 *
 * Levels (M77 `v11xnvt3`):
 *  1. the source project's type — at home: the project has the subject (its
 *     Capability Model); toward others: the type's mode of the cell
 *     (`cellModeOf`), `none` never applies;
 *  2. the source's relation toward the target (`config.access`) — turns `pick`
 *     cells on, `open` cells off; the effective mode (`"*"` entry) and the
 *     cell coverage come from `config.ts` (`effectiveCellMode`, `accessCovers`);
 *  3. the target — a hook ({@link TargetLevelCheck}); this module passes by
 *     default, the target's subject/switch/value checks are
 *     `targetLevelCheck` of `target-level.ts`;
 *  4. the turn's context type — the row's `self` / `others` / `except`;
 *  5. the turn modifiers (`turn-modifiers.ts`).
 *
 * At home levels 1, 4, 5 count; toward another project 1–5. A subject of
 * workspace scope (`projects`, `remote-runs`, `shadows`) is an own cell every
 * type has: levels 1, 4, 5, the relation never applies (M77 `7egx3m6g`). The
 * subject `host` counts levels 4 and 5 only.
 *
 * Presence vs call (M77 `n9aokqj2`): a tool is in the turn when its cell passes
 * levels 1, 4 and 5 — none of them depends on the relation, so the tool set and
 * the declarations of target parameters stay constant for the whole thread; a
 * change of the relation changes only the result of a call. A call is
 * evaluated over levels 1–5 separately for every target parameter.
 *
 * A cell's subject is the operation's address: an effect in another subject of
 * the same project does not change the cell (M77 `z276dp6r`).
 */

import type { CellAction, CellMode } from '../../shared/project-types.js';
import { CELL_ACTIONS, cellModeOf } from '../../shared/project-types.js';
import { ACCESS_ALL_TARGETS, accessAllowCells, accessCovers, effectiveCellMode } from '../config.js';
import type { AccessConfig } from '../config.js';
import type { OperationTarget } from '../operations/catalog.js';
import { OPERATION_CELLS } from '../operations/operation-cells.js';
import type { OperationCell } from '../operations/operation-cells.js';
import { hostSubjectRegistry } from '../project-types/capabilities.js';
import type { SubjectScope } from '../project-types/capabilities.js';
import type { RowCells } from '../services/context-types/row.js';
import type { AccessCell, AccessDeniedError, AccessLevel } from './access-denied.js';
import { accessDenied } from './access-denied.js';
import { cellCovers } from './turn-modifiers.js';
import type { TurnCellFilter } from './turn-modifiers.js';

/** The source project as the evaluation sees it. */
export interface AccessSource {
  /** The project's id (a target equal to it is the project itself). */
  readonly id: string;
  /** The project's Capability Model: subjects (incl. those in every type) and switches. */
  readonly capabilities: ReadonlySet<string>;
  /** The type's modes toward other projects (`ProjectTypeCapabilities.others`). */
  readonly others: Readonly<Record<string, CellMode>>;
  /** The source's relation, `config.access`; absent = no entries. */
  readonly access?: AccessConfig;
}

/** Where the evaluated cell points. */
export type AccessToward =
  /** The project itself. */
  | { readonly kind: 'self' }
  /**
   * Another project. `projectId` is required in `call` mode; in `presence`
   * mode it is `null` (the tool's declaration does not depend on a target).
   */
  | { readonly kind: 'others'; readonly projectId: string | null };

export const TOWARD_SELF: AccessToward = { kind: 'self' };
export const TOWARD_OTHERS: AccessToward = { kind: 'others', projectId: null };

/** The answer of level 3 for one target. */
export type TargetLevelVerdict = { readonly pass: true } | { readonly pass: false; readonly hint?: string; readonly message?: string };

/**
 * Level 3 — the target: has the subject (and the switch a subject needs to be
 * read from outside), and for `dispatch` the context-type value and posture.
 */
export type TargetLevelCheck = (query: {
  readonly target: string;
  readonly subject: string;
  readonly action: CellAction;
}) => TargetLevelVerdict;

/** The default level-3 hook: every target passes. */
export const passTargetLevel: TargetLevelCheck = () => ({ pass: true });

export type AccessEvaluationMode = 'presence' | 'call';

export interface EvaluateAccessInput {
  readonly source: AccessSource;
  readonly toward: AccessToward;
  readonly subject: string;
  readonly action: CellAction;
  /** The catalog name of the operation, for the row's `except`; absent = no exception applies. */
  readonly operation?: string;
  /** The companion's dispatch (`towarzyszy`), for level 5's companion rule; only with the operation's own cell. */
  readonly towarzyszy?: string | null;
  /** The turn's row cells, base cells merged (`rowCells(row)`). `null` = no level 4 (no turn). */
  readonly row: RowCells | null;
  /** The turn's level-5 filter (`turnCellFilter`). `null` = no level 5 (no turn). */
  readonly modifiers: TurnCellFilter | null;
  readonly mode: AccessEvaluationMode;
  /** Level 3; default {@link passTargetLevel}. */
  readonly targetCheck?: TargetLevelCheck;
}

export type AccessDecision =
  | { readonly pass: true }
  | { readonly pass: false; readonly level: AccessLevel; readonly refusal: AccessDeniedError };

const PASS: AccessDecision = { pass: true };

/** The scope of a subject; an unregistered one (e.g. a plugin's) counts as a project subject. */
function subjectScope(subject: string): SubjectScope {
  return hostSubjectRegistry().get(subject)?.scope ?? 'project';
}

/**
 * The relation's verdict (level 2) on `subject:action` toward `target`: the
 * effective mode (type mode changed by the `"*"` entry) decides what the
 * target's own entry may do — `allow` turns a `pick` cell on, `deny` turns an
 * `open` cell off. A target's own entry wins over `"*"`.
 */
export function relationAdmits(
  source: Pick<AccessSource, 'others' | 'access'>,
  target: string,
  subject: string,
  action: CellAction,
): boolean {
  const access = source.access ?? {};
  const has = (key: string) => Object.prototype.hasOwnProperty.call(access, key);
  const star = has(ACCESS_ALL_TARGETS) ? access[ACCESS_ALL_TARGETS] : undefined;
  const entry = target !== ACCESS_ALL_TARGETS && has(target) ? access[target] : undefined;
  const mode = effectiveCellMode(source.others, subject, action, star);
  if (mode === 'none') return false;
  if (mode === 'open') return !accessCovers(entry?.deny ?? [], subject, action);
  return accessCovers(accessAllowCells(entry), subject, action);
}

function refuse(level: AccessLevel, cell: AccessCell, target: string | null, extra: { hint?: string; message?: string } = {}): AccessDecision {
  return { pass: false, level, refusal: accessDenied({ level, cell, target, ...extra }) };
}

/**
 * THE access evaluation (M77 `sk51nzdg`): pass, or the first failing level
 * with its `ACCESS_DENIED` refusal. A target equal to the source's id is the
 * project itself.
 */
export function evaluateAccess(input: EvaluateAccessInput): AccessDecision {
  const { source, subject, action, mode } = input;
  const cell = `${subject}:${action}` as AccessCell;
  const scope = subjectScope(subject);
  const targetId = input.toward.kind === 'others' ? input.toward.projectId : null;
  const towardOthers = input.toward.kind === 'others' && targetId !== source.id;
  if (towardOthers && mode === 'call' && targetId === null) {
    throw new Error('evaluateAccess: a call toward another project needs the target project id');
  }
  // Workspace-scope subjects are own cells: no relation, no target level; host counts 4 and 5 only.
  const ownCell = !towardOthers || scope !== 'project';
  const reported = towardOthers ? targetId : null;

  // Level 1 — the source's type.
  if (scope !== 'host') {
    if (ownCell) {
      if (!source.capabilities.has(subject)) return refuse(1, cell, reported);
    } else if (cellModeOf(source.others, subject, action) === 'none') {
      return refuse(1, cell, reported);
    }
  }

  if (mode === 'call' && !ownCell && targetId !== null) {
    // Level 2 — the relation.
    if (!relationAdmits(source, targetId, subject, action)) return refuse(2, cell, targetId);
    // Level 3 — the target.
    const verdict = (input.targetCheck ?? passTargetLevel)({ target: targetId, subject, action });
    if (!verdict.pass) return refuse(3, cell, targetId, { hint: verdict.hint, message: verdict.message });
  }

  // Level 4 — the row's self / others / except.
  if (input.row) {
    const listed = towardOthers && scope === 'project' ? input.row.others : input.row.self;
    const concrete = { przedmiot: subject, dzialanie: action };
    if (!listed.some((c) => cellCovers(c, concrete))) return refuse(4, cell, reported);
    const exception = input.operation ? input.row.except.find((e) => e.operation === input.operation) : undefined;
    if (exception) {
      return refuse(4, cell, reported, {
        hint: `This thread's context type leaves ${input.operation} out: ${exception.reason}`,
      });
    }
  }

  // Level 5 — the turn modifiers.
  if (input.modifiers) {
    const cutting = input.modifiers.cuttingModifier({
      przedmiot: subject,
      dzialanie: action,
      towarzyszy: input.towarzyszy ?? null,
    });
    if (cutting) return refuse(5, cell, reported, { hint: `The turn modifier ${cutting} does not allow ${cell}; leave it and ask again.` });
  }
  return PASS;
}

/**
 * 2.2.8 (M31 `2y6f9py8`, `qtqqqwfp`; brief §5.3) — the turn's cells toward ONE
 * project: every cell `subject:action` of a project-scope subject that passes
 * levels 1, 2, 4 and 5 toward `target`. Level 3 (the target) is not asked —
 * the answer says whether the turn is CONNECTED to the project, not whether a
 * given call there would find its subject. The relation (level 2) is the
 * source's `access` as handed in; a source without one has no entry.
 *
 * A target equal to the source's id is the project itself: levels 1, 4, 5 at
 * home. Workspace- and host-scope subjects are never listed — they are not
 * cells toward a project. An empty list means no connection.
 */
export function turnCellsToward(
  target: string,
  ctx: Pick<AccessTurnContext, 'source' | 'row' | 'modifiers'>,
): AccessCell[] {
  const cells: AccessCell[] = [];
  for (const s of hostSubjectRegistry().list()) {
    if (s.scope !== 'project') continue;
    for (const action of CELL_ACTIONS) {
      const decision = evaluateAccess({
        source: ctx.source,
        toward: { kind: 'others', projectId: target },
        subject: s.id,
        action,
        row: ctx.row,
        modifiers: ctx.modifiers,
        mode: 'call',
      });
      if (decision.pass) cells.push(`${s.id}:${action}` as AccessCell);
    }
  }
  return cells;
}

/** Throws the refusal of a failing decision. */
export function assertAccess(input: EvaluateAccessInput): void {
  const decision = evaluateAccess(input);
  if (!decision.pass) throw decision.refusal;
}

// ── presence and call over operation records (operation-cells.ts) ─────────────

/** What presence and call helpers need besides the operation. */
export interface AccessTurnContext {
  readonly source: AccessSource;
  readonly row: RowCells | null;
  readonly modifiers: TurnCellFilter | null;
  readonly targetCheck?: TargetLevelCheck;
  /** The operation records; default {@link OPERATION_CELLS}. */
  readonly cells?: Readonly<Record<string, OperationCell>>;
}

function recordOf(operation: string, ctx: AccessTurnContext): OperationCell | undefined {
  return (ctx.cells ?? OPERATION_CELLS)[operation];
}

/**
 * Does the operation act at home in the source project — the source has the
 * operation's subject (its address), or the subject is a workspace or host
 * one? An operation without a home address (e.g. `create_patch` from a code
 * project, which has no `patches`) acts only through its target parameters.
 */
export function actsAtHome(rec: OperationCell, ctx: Pick<AccessTurnContext, 'source'>): boolean {
  return subjectScope(rec.przedmiot) !== 'project' || ctx.source.capabilities.has(rec.przedmiot);
}

/**
 * Does the target parameter carry the operation's own cell — the operation
 * then acts IN the target project (`ask` → `consultations:dispatch`,
 * `spec_project_release_show` → `releases:read`), instead of reading an input
 * there for an effect at home (`create_brief`'s `origin.spec`)?
 */
function actsInTarget(rec: OperationCell, element: OperationTarget): boolean {
  return element.przedmiot === rec.przedmiot && element.dzialanie === rec.dzialanie;
}

/**
 * Presence of a non-companion operation (M77 `n9aokqj2`): an operation without
 * a home address (with target parameters) is present through one of its
 * target cells. An operation that acts at home is present through its own
 * cell, or — W05 (brief §3.2) — through a target parameter carrying that same
 * cell toward others: the operation then acts in the other project, so the
 * row's `others` decides (`ask` in `codebase_chat`, whose `others` alone has
 * `consultations:dispatch`; `spec_project_*` in `code_reader`, whose `others`
 * alone has `releases:read`). A target parameter whose cell differs (an
 * input read elsewhere) never brings the tool in — with or without a home
 * address: `update_brief` in a project without `briefs` is absent even where
 * its `origin.spec` (`releases:read` toward others) would pass.
 */
function operationPresent(operation: string, rec: OperationCell, ctx: AccessTurnContext): boolean {
  if (rec.cele.length === 0) return ownCellPresent(operation, rec, ctx);
  const throughTarget = () => rec.cele.some((t) => actsInTarget(rec, t) && targetParamDeclared(operation, t, ctx));
  if (!actsAtHome(rec, ctx)) return throughTarget();
  return ownCellPresent(operation, rec, ctx) || throughTarget();
}

function ownCellPresent(operation: string, rec: OperationCell, ctx: AccessTurnContext): boolean {
  return evaluateAccess({
    source: ctx.source,
    toward: TOWARD_SELF,
    subject: rec.przedmiot,
    action: rec.dzialanie,
    operation,
    towarzyszy: rec.towarzyszy,
    row: ctx.row,
    modifiers: ctx.modifiers,
    mode: 'presence',
  }).pass;
}

/**
 * Is the target parameter `element` of `operation` in the tool's declaration?
 * Its cell toward others passes levels 1, 4 and 5.
 */
export function targetParamDeclared(operation: string, element: OperationTarget, ctx: AccessTurnContext): boolean {
  return evaluateAccess({
    source: ctx.source,
    toward: TOWARD_OTHERS,
    subject: element.przedmiot,
    action: element.dzialanie,
    operation,
    row: ctx.row,
    modifiers: ctx.modifiers,
    mode: 'presence',
  }).pass;
}

/**
 * Does the dispatch a companion serves pass levels 1 and 4 — at home, or
 * toward others through one of its target parameters?
 */
function dispatchPassesOneAndFour(dispatch: string, ctx: AccessTurnContext): boolean {
  const rec = recordOf(dispatch, ctx);
  if (!rec) return false;
  return operationPresent(dispatch, rec, { ...ctx, modifiers: null });
}

/**
 * A companion operation (record `towarzyszy`) is in the turn when its own cell
 * passes levels 1, 4 and 5 (the companion rule of level 5 included) and the
 * dispatch it serves passes levels 1 and 4. An operation that is no companion
 * answers `false`.
 */
export function companionPresent(operation: string, ctx: AccessTurnContext): boolean {
  const rec = recordOf(operation, ctx);
  if (!rec?.towarzyszy) return false;
  return ownCellPresent(operation, rec, ctx) && dispatchPassesOneAndFour(rec.towarzyszy, ctx);
}

/**
 * Is the tool of `operation` in the turn (M77 `n9aokqj2`)? An operation that
 * acts at home is present when its own cell passes levels 1, 4 and 5 (its
 * target parameters only add declarations); an operation whose only target is
 * another project is present when one of its target parameters passes them
 * toward others; a companion follows {@link companionPresent}. An operation
 * without a record fails closed (`false`).
 */
export function toolPresent(operation: string, ctx: AccessTurnContext): boolean {
  const rec = recordOf(operation, ctx);
  if (!rec) return false;
  if (rec.towarzyszy) return companionPresent(operation, ctx);
  return operationPresent(operation, rec, ctx);
}

/** Reads a (dotted) parameter path such as `origin.spec` from a call's arguments. */
function paramValue(args: Readonly<Record<string, unknown>>, path: string): unknown {
  let value: unknown = args;
  for (const key of path.split('.')) {
    if (value === null || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/**
 * A call of `operation` (mode `call`). When the operation acts at home (the
 * source has its subject, or the subject is a workspace/host one) its own cell
 * is evaluated first; then every target parameter whose value names another
 * project is evaluated over levels 1–5 on its own. The first failure is
 * reported. The own cell is skipped only when a named target carries the
 * operation's own cell (the operation acts there); a call of an operation
 * without a home address naming no such target is judged on its own cell
 * (and refused at level 1).
 *
 * Fails closed: an operation without a record in the operation cells throws —
 * every catalog operation must have one (catalog audit). A caller that needs
 * pass-through for unrecorded operations checks the record itself.
 */
export function evaluateOperationCall(
  operation: string,
  args: Readonly<Record<string, unknown>>,
  ctx: AccessTurnContext,
): AccessDecision {
  const rec = recordOf(operation, ctx);
  if (!rec) throw new Error(`evaluateOperationCall: the operation ${operation} has no cell record (operation-cells.ts)`);
  const targets: Array<{ element: OperationTarget; projectId: string }> = [];
  for (const element of rec.cele) {
    const value = paramValue(args, element.parametr);
    if (typeof value !== 'string' || value === '' || value === ctx.source.id) continue;
    targets.push({ element, projectId: value });
  }
  // A named target carrying the own cell: the operation acts there, not at home.
  // An input read elsewhere (a target with another cell) never replaces the own cell.
  const actsElsewhere = targets.some(({ element }) => actsInTarget(rec, element));
  if (!actsElsewhere) {
    const own = evaluateAccess({
      source: ctx.source,
      toward: TOWARD_SELF,
      subject: rec.przedmiot,
      action: rec.dzialanie,
      operation,
      towarzyszy: rec.towarzyszy,
      row: ctx.row,
      modifiers: ctx.modifiers,
      mode: 'call',
    });
    if (!own.pass) return own;
  }
  for (const { element, projectId: value } of targets) {
    const decision = evaluateAccess({
      source: ctx.source,
      toward: { kind: 'others', projectId: value },
      subject: element.przedmiot,
      action: element.dzialanie,
      operation,
      row: ctx.row,
      modifiers: ctx.modifiers,
      mode: 'call',
      targetCheck: ctx.targetCheck,
    });
    if (!decision.pass) return decision;
  }
  return PASS;
}
