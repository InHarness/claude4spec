/**
 * 2.2.8 (M77 `v11xnvt3` level 3, `3wkpfj2n`; M44 `tug9fzdn`, `py5ia7r4`; brief
 * §2.4, criterion 2.7-08) — the TARGET level of the access evaluation, the
 * hook {@link TargetLevelCheck} of `evaluate.ts` filled in.
 *
 * A call toward another project passes level 3 when the target:
 *  - has the cell's subject in its Capability Model (its resolved type, M57
 *    `rdztxzb8`), so an enabled relation does not reach a subject the target
 *    does not have;
 *  - for a READ from outside, has the switches the subject's registry entry
 *    asks for (`externalReadRequires`, e.g. `skills` → `skill-exposure`);
 *  - for `threads:dispatch`, has in its project registry (M44 `tug9fzdn`) a
 *    value of the delegation set (M44 `py5ia7r4`: `Wejście: zlecenie`, or the
 *    `domyślny` value, which contains it); for `consultations:dispatch`, a
 *    value with `Wejście: konsultacja`. The posture of such a value accepts
 *    the turn as long as it asks for no plan mode — plan mode on a value with
 *    posture `niedostępna` stays the owner's `PLAN_MODE_UNAVAILABLE`.
 *
 * What is not a level stays with the owners of the operations (M77 `3wkpfj2n`):
 * a named dispatch value outside the delegation set, plan mode that the
 * value's posture refuses, and every check at home — e.g. the generic
 * create-thread route's `PROJECT_WITHOUT_CONSULTATION` — since level 3 runs
 * only in `call` mode and only toward another project (`evaluateAccess`).
 * A target the resolver does not know passes: its absence is the operation's
 * own refusal (project not found), not an access level.
 */

import type { CellAction } from '../../shared/project-types.js';
import { CONSULTATIONS_SUBJECT, THREADS_SUBJECT } from '../../shared/subjects.js';
import { hostSubjectRegistry, type SubjectRegistry } from '../project-types/capabilities.js';
import {
  CONTEXT_TYPE_ROWS,
  consultationRowOf,
  dispatchRowsOf,
  projectContextTypeRows,
} from '../services/context-types/registry.js';
import type { ContextTypeRow } from '../services/context-types/row.js';
import type { TargetLevelCheck, TargetLevelVerdict } from './evaluate.js';

/** What level 3 reads of a target project: its Capability Model (`ResolvedProjectType.capabilities`, `ProjectContext.capabilities`). */
export interface AccessTargetView {
  readonly capabilities: ReadonlySet<string>;
}

/** Looks a target project up by id; `null` = the host knows no such project. */
export type AccessTargetResolver = (projectId: string) => AccessTargetView | null;

export interface TargetLevelOptions {
  /** The subject registry; default the host's. */
  readonly subjects?: SubjectRegistry;
  /** The context-type rows the project registry is filtered from; default the host's code map. */
  readonly rows?: readonly ContextTypeRow[];
}

const PASS: TargetLevelVerdict = { pass: true };

function lacks(target: string, cell: string, what: string): TargetLevelVerdict {
  return {
    pass: false,
    message: `Access denied: the project ${target} has no ${what}, so ${cell} cannot act there.`,
    hint: `The project ${target} lacks ${what}; its type decides that, not the connection — choose a project that has it.`,
  };
}

/**
 * The level-3 verdict for one call: `subject:action` toward the project
 * `target`, whose Capability Model is `view.capabilities`.
 */
export function judgeTarget(
  view: AccessTargetView,
  query: { readonly target: string; readonly subject: string; readonly action: CellAction },
  options: TargetLevelOptions = {},
): TargetLevelVerdict {
  const { target, subject, action } = query;
  const cell = `${subject}:${action}`;
  const capabilities = view.capabilities;
  if (!capabilities.has(subject)) return lacks(target, cell, `the subject "${subject}"`);
  if (action === 'read') {
    const declaration = (options.subjects ?? hostSubjectRegistry()).get(subject);
    const missing = (declaration?.externalReadRequires ?? []).filter((r) => !capabilities.has(r));
    if (missing.length > 0) {
      return lacks(target, cell, `the switch ${missing.map((m) => `"${m}"`).join(', ')} that reading "${subject}" from outside requires`);
    }
  }
  if (action === 'dispatch' && (subject === THREADS_SUBJECT || subject === CONSULTATIONS_SUBJECT)) {
    const registry = projectContextTypeRows(capabilities, options.rows ?? CONTEXT_TYPE_ROWS);
    if (subject === CONSULTATIONS_SUBJECT && consultationRowOf(registry) === null) {
      return lacks(target, cell, 'a context-type value with the consultation entry');
    }
    if (subject === THREADS_SUBJECT && dispatchRowsOf(registry).length === 0) {
      return lacks(target, cell, 'a context-type value that accepts a dispatched thread');
    }
  }
  return PASS;
}

/**
 * The level-3 hook over a resolver of target projects — what a caller passes
 * as `targetCheck` to `evaluateAccess` / `evaluateOperationCall`.
 */
export function targetLevelCheck(resolve: AccessTargetResolver, options: TargetLevelOptions = {}): TargetLevelCheck {
  return (query) => {
    const view = resolve(query.target);
    if (!view) return PASS;
    return judgeTarget(view, query, options);
  };
}
