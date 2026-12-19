/**
 * 2.2.8 (M77 `nwxg2305`, `n9aokqj2`, `9tul0ejb`; M44 `7q3ny9bb`; brief §2.6) —
 * the access evaluation in its CONNECTION form: the external channel (an MCP
 * or CLI connection).
 *
 * A connection has no turn, so levels 4 and 5 have no turn form there:
 *
 *  - level 4 is the CONNECTION PROFILE — the `self` cells of the connection's
 *    context-type row with the base cells merged in (`rowCells`), and the
 *    row's `except`;
 *  - level 5 does not exist: no turn modifier ever applies.
 *
 * The external channel does NOT evaluate a parameter pointing at another
 * project: the connection's pin is a default project, not a boundary (a gate
 * on a pinned connection would isolate nothing while a workspace connection
 * reads every project with the same credential). So this form never emits
 * `ACCESS_DENIED` toward another project; only the own cell of an operation
 * that acts in the connection's project is evaluated (levels 1 and 4).
 *
 * Skills of other projects the channel takes from the relation of the
 * connection's project ({@link connectionSkillProjects}).
 *
 * Consumers: the `mcp` channel's profile gate (W05, `operations/profiles.ts`
 * `PROFILES` / `profileAdmits` / `mcpChannelProfilesFor`) and the external
 * skills' source (W09). This module does not rewrite them.
 */

import { accessTargetsWith, SKILLS_PACKAGE } from '../config.js';
import type { AccessConfig } from '../config.js';
import { OPERATION_CELLS } from '../operations/operation-cells.js';
import type { OperationCell } from '../operations/operation-cells.js';
import { contextTypeRowOf } from '../services/context-types/registry.js';
import { rowCells } from '../services/context-types/row.js';
import type { ContextTypeRow, RowCells } from '../services/context-types/row.js';
import { actsAtHome, evaluateAccess, TOWARD_SELF } from './evaluate.js';
import type { AccessDecision, AccessSource } from './evaluate.js';
import { cellCovers } from './turn-modifiers.js';

/**
 * The connection profile of a context-type row: its `self` cells with the base
 * cells, its `except`. `others` is empty — the external channel never
 * evaluates a cell toward another project.
 */
export function connectionProfile(row: Pick<ContextTypeRow, 'cells'>): RowCells {
  const cells = rowCells(row);
  return { self: cells.self, others: [], except: cells.except };
}

/** The connection profile of the registry value `value`, or `undefined` for a value outside the registry. */
export function connectionProfileOf(value: string): RowCells | undefined {
  const row = contextTypeRowOf(value);
  return row ? connectionProfile(row) : undefined;
}

/** What the connection form of the evaluation needs. */
export interface ConnectionAccessContext {
  /** The connection's project (its relation is not read by this form). */
  readonly source: Pick<AccessSource, 'id' | 'capabilities' | 'others'>;
  /** The connection profile ({@link connectionProfile}). */
  readonly profile: RowCells;
  /** The operation records; default `OPERATION_CELLS`. */
  readonly cells?: Readonly<Record<string, OperationCell>>;
}

function recordOf(operation: string, ctx: ConnectionAccessContext): OperationCell | undefined {
  return (ctx.cells ?? OPERATION_CELLS)[operation];
}

/** The own cell of `operation` in the connection's project: level 1 and the profile (level 4); no modifiers. */
function ownCell(operation: string, rec: OperationCell, ctx: ConnectionAccessContext): AccessDecision {
  return evaluateAccess({
    source: ctx.source,
    toward: TOWARD_SELF,
    subject: rec.przedmiot,
    action: rec.dzialanie,
    operation,
    towarzyszy: rec.towarzyszy,
    row: ctx.profile,
    modifiers: null,
    mode: 'call',
  });
}

/**
 * Is the tool of `operation` exposed on the connection? An operation acting in
 * the connection's project (or without target parameters) needs its own cell
 * to pass levels 1 and 4 (the profile); an operation whose only target is
 * another project is exposed when the profile holds one of its target cells —
 * its parameter itself is never evaluated. A companion also needs the dispatch
 * it serves to be exposed. An operation without a record fails closed.
 */
export function connectionToolPresent(operation: string, ctx: ConnectionAccessContext): boolean {
  const rec = recordOf(operation, ctx);
  if (!rec) return false;
  let present: boolean;
  if (actsAtHome(rec, ctx) || rec.cele.length === 0) {
    present = ownCell(operation, rec, ctx).pass;
  } else {
    present = rec.cele.some((t) =>
      ctx.profile.self.some((c) => cellCovers(c, { przedmiot: t.przedmiot, dzialanie: t.dzialanie })),
    );
  }
  if (!present) return false;
  return rec.towarzyszy ? connectionToolPresent(rec.towarzyszy, ctx) : true;
}

/** A target parameter on the connection is always declared: the channel does not evaluate it. */
export function connectionTargetParamDeclared(): boolean {
  return true;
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
 * A call of `operation` on the connection. Only the own cell in the
 * connection's project is evaluated (levels 1 and 4 over the profile, no
 * modifiers), when the operation acts there or names no other project; a
 * parameter pointing at another project passes unevaluated, so this never
 * refuses toward another project. Fails closed (throws) on an operation
 * without a record, like `evaluateOperationCall`.
 */
export function evaluateConnectionCall(
  operation: string,
  args: Readonly<Record<string, unknown>>,
  ctx: ConnectionAccessContext,
): AccessDecision {
  const rec = recordOf(operation, ctx);
  if (!rec) throw new Error(`evaluateConnectionCall: the operation ${operation} has no cell record (operation-cells.ts)`);
  const namesOther = rec.cele.some((t) => {
    const value = paramValue(args, t.parametr);
    return typeof value === 'string' && value !== '' && value !== ctx.source.id;
  });
  if (actsAtHome(rec, ctx) || !namesOther) return ownCell(operation, rec, ctx);
  return { pass: true };
}

/**
 * The projects whose skills the external channel offers besides the
 * connection's own: the targets of the connection project's relation whose
 * entry enables `skills:read` (the `#skills` package), in the relation's order.
 */
export function connectionSkillProjects(access: AccessConfig | undefined): string[] {
  return accessTargetsWith(access, SKILLS_PACKAGE);
}
