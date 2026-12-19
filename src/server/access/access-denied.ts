/**
 * 2.2.8 (M77 `3wkpfj2n`, brief §2.5) — the refusal of the access evaluation.
 *
 * One code, `ACCESS_DENIED` (declared once in `operations/error-codes.ts`),
 * whatever the operation: a call toward a project is a triple target × subject
 * × action, and the evaluation refuses it at the first level it fails. The
 * refusal carries `details { level, cell, target, hint }` — the level that
 * refused, the cell (`subject:action`), the target project id (`null` for a
 * refusal at home) and what fixes it (for a relation refusal: the settings card
 * that connects the project). Its message is one sentence the agent can repeat
 * to the user, independent of the operation. REST renders it as 403 on every
 * route; MCP and `internal` carry `details` in the tool envelope.
 *
 * Conditions of the target that are not a level of the evaluation are NOT this
 * refusal: they keep their owners' codes (`PROJECT_WITHOUT_CONSULTATION`, an
 * invalid dispatch value, `PLAN_MODE_UNAVAILABLE`, `PLAN_MODE_DELEGATION_DENIED`).
 */

import type { SubjectId } from '../../shared/subjects.js';
import type { OperationAction } from '../operations/catalog.js';
import { ACCESS_DENIED } from '../operations/error-codes.js';
import { DomainError } from '../services/tags.js';

/**
 * The five levels of the evaluation (M77 `v11xnvt3`):
 * 1 — the source project's type (at home: the subject; toward others: the cell mode);
 * 2 — the source's relation toward the target (turns `pick` on, `open` off);
 * 3 — the target (has the subject, its switch, and for `dispatch` the value and posture);
 * 4 — the turn's context type (`self`, `others`, `except`);
 * 5 — the turn modifiers (plan mode, consultation turn, workflow sub-thread, delegated thread).
 */
export type AccessLevel = 1 | 2 | 3 | 4 | 5;

/** A cell, written `subject:action`. */
export type AccessCell = `${SubjectId}:${OperationAction}`;

/** The details every `ACCESS_DENIED` carries. */
export interface AccessDeniedDetails {
  readonly level: AccessLevel;
  readonly cell: AccessCell;
  /** The target project id; `null` when the refusal is at home (levels 1, 4, 5 without a target). */
  readonly target: string | null;
  /** What fixes it, e.g. the settings card on which to connect the project. */
  readonly hint: string;
}

/** The error the evaluation throws: a `DomainError` with code `ACCESS_DENIED` and its details. */
export class AccessDeniedError extends DomainError {
  readonly details: AccessDeniedDetails;
  constructor(details: AccessDeniedDetails, message: string) {
    super(ACCESS_DENIED, message, details.hint);
    this.name = 'AccessDeniedError';
    this.details = details;
  }
}

/**
 * The settings cards that connect a project, by the cell's subject: a spec
 * project's releases and patches on `#spec-projects`, a skill project on
 * `#skills`; anything else on the access card.
 */
export type AccessSettingsCard = 'spec-projects' | 'skills' | 'access';

/** The card that connects a target for a cell (M77 `gbqgqnm6`). */
export function settingsCardForCell(cell: AccessCell): AccessSettingsCard {
  const subject = cell.slice(0, cell.indexOf(':'));
  if (subject === 'skills') return 'skills';
  if (subject === 'releases' || subject === 'patches') return 'spec-projects';
  return 'access';
}

/** The hint of a relation refusal (level 2): the card on which to connect the target. */
export function relationHint(target: string, card: AccessSettingsCard): string {
  return `Connect project ${target} on the #${card} card of this project's settings.`;
}

function defaultHint(level: AccessLevel, cell: AccessCell, target: string | null): string {
  switch (level) {
    case 1:
      return `The project type allows no ${cell}${target ? ' toward other projects' : ''}; use a project whose type has it.`;
    case 2:
      return relationHint(target ?? 'the target', settingsCardForCell(cell));
    case 3:
      return `Choose a project that has ${cell.slice(0, cell.indexOf(':'))}, or enable it in that project.`;
    case 4:
      return `Use a thread whose context type allows ${cell}.`;
    case 5:
      return `Leave the current turn mode (e.g. plan mode) and ask again.`;
  }
}

function defaultMessage(level: AccessLevel, cell: AccessCell, target: string | null): string {
  const toward = target ? ` toward project ${target}` : '';
  switch (level) {
    case 1:
      return `This project's type does not allow ${cell}${toward}.`;
    case 2:
      return `This project is not connected to project ${target ?? '(unknown)'} for ${cell}.`;
    case 3:
      return `Project ${target ?? '(unknown)'} does not offer ${cell}.`;
    case 4:
      return `This thread's context type does not allow ${cell}${toward}.`;
    case 5:
      return `The current turn mode does not allow ${cell}${toward}.`;
  }
}

/**
 * Builds the refusal. `hint` and `message` default to a sentence per level;
 * a caller that knows better (a specific card, a switch) passes its own.
 */
export function accessDenied(input: {
  level: AccessLevel;
  cell: AccessCell;
  target: string | null;
  hint?: string;
  message?: string;
}): AccessDeniedError {
  const { level, cell, target } = input;
  const hint = input.hint ?? defaultHint(level, cell, target);
  const message = input.message ?? defaultMessage(level, cell, target);
  return new AccessDeniedError({ level, cell, target, hint }, message);
}
