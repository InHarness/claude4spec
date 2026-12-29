/**
 * M05 (`7eom6hnt`, "Doręczenie wiadomości zlecenia") — the content of a dispatch
 * message and its one English wording, shared by both kinds of source (a local
 * workflow run and a Remote Run). The owners of the sources never repeat it:
 * they hand the fields, this module renders them.
 *
 * Pure: no store, no turn — so the turn runtime can render a held message it
 * appends to a person's turn (M05 `c82l2zuv`) without importing the delivery.
 */
import type { WorkflowRunQueueKind } from '../../shared/workflow-runs.js';
import type { DispatchSourceKind } from './chat.js';

/**
 * The state of the dispatched work at the "end" being reported. 2.2.43 (M05
 * `7eom6hnt`, M66 `5mi1wft5`): `not-started` — a local run that left the start
 * queue without starting.
 */
export type DispatchMessageState = 'waiting' | 'done' | 'interrupted' | 'not-started' | 'finished' | 'unknown';

/** The fields of a dispatch message (M05 `7eom6hnt`). */
export interface DispatchMessageContent {
  /** Kind of source: a local run or a Remote Run. */
  sourceKind: DispatchSourceKind;
  /** Project of the dispatched object. */
  project: string;
  /** Id of the local run, or the runId of the Remote Run. */
  runId: string;
  workflow?: string | null;
  artifact?: string | null;
  /**
   * `waiting`, `done`, `interrupted` or `not-started` for a local run; for a
   * Remote Run `finished` (with `outcome` and `runState`) or `unknown`.
   */
  state: DispatchMessageState;
  /**
   * 2.2.43 (M66 `5mi1wft5`): `not-started` only — the kind of the start-queue
   * entry that left without starting (from the queue's register).
   */
  queueKind?: WorkflowRunQueueKind | null;
  /** Remote Run, `finished` only. */
  outcome?: string | null;
  /** Remote Run, `finished` only. */
  runState?: string | null;
  /**
   * `waiting` and `not-started` only; at `not-started` the refusal's code and
   * message, or `cancelled`.
   */
  reason?: string | null;
  /** `waiting` only. */
  question?: string | null;
  /** Summary of the report. */
  reportSummary?: string | null;
  /** How to answer or continue: the tool and its parameters. */
  answerHint?: { tool: string; parameters: string | Record<string, unknown> } | null;
}

export const DISPATCH_MESSAGE_CLOSING =
  'Answer it yourself, act on it, or ask the user in this thread when the decision is theirs.';

const present = (v: string | null | undefined): v is string => typeof v === 'string' && v.trim() !== '';

function stateLine(c: DispatchMessageContent): string {
  if (c.state === 'unknown') return 'State: unknown';
  if (c.sourceKind === 'remote-run' && c.state === 'finished') {
    const details = [present(c.outcome) ? c.outcome : null, present(c.runState) ? `run state ${c.runState}` : null].filter(
      (p): p is string => p !== null,
    );
    return details.length > 0 ? `State: finished (${details.join(', ')})` : 'State: finished';
  }
  return `State: ${c.state}`;
}

/**
 * The wording, line by line, in the spec's order; a line without a value is
 * left out (on the `Workflow · Artifact` line, each half alone).
 */
export function renderDispatchMessage(c: DispatchMessageContent): string {
  const kind = c.sourceKind === 'remote-run' ? 'Remote Run' : 'local workflow run';
  const lines: string[] = [`Run update: ${kind} ${c.runId} in project ${c.project}`];
  const wa = [
    present(c.workflow) ? `Workflow: ${c.workflow}` : null,
    present(c.artifact) ? `Artifact: ${c.artifact}` : null,
  ].filter((p): p is string => p !== null);
  if (wa.length > 0) lines.push(wa.join(' · '));
  lines.push(stateLine(c));
  // A Remote Run `finished` with its workflow run `waiting` carries the question too (M55 `unpryb0o`).
  if (c.state === 'waiting' || (c.sourceKind === 'remote-run' && c.state === 'finished' && c.runState === 'waiting')) {
    if (present(c.reason)) lines.push(`Waiting on: ${c.reason}`);
    if (present(c.question)) lines.push(`Question: ${c.question}`);
  }
  // 2.2.43 (M05 `7eom6hnt`): in the same place, only at `not-started`.
  if (c.state === 'not-started' && present(c.reason)) lines.push(`Not started because: ${c.reason}`);
  if (present(c.reportSummary)) lines.push(`Report: ${c.reportSummary}`);
  if (c.answerHint && present(c.answerHint.tool)) {
    const params =
      typeof c.answerHint.parameters === 'string' ? c.answerHint.parameters : JSON.stringify(c.answerHint.parameters);
    lines.push(present(params) ? `To answer or continue: ${c.answerHint.tool} with ${params}` : `To answer or continue: ${c.answerHint.tool}`);
  }
  lines.push(DISPATCH_MESSAGE_CLOSING);
  return lines.join('\n');
}

/**
 * The text of a held message from its journal payload (`payload_json`). A
 * payload that does not parse is handed over as it is rather than dropped.
 */
export function renderDispatchPayload(payloadJson: string): string {
  try {
    const v = JSON.parse(payloadJson) as DispatchMessageContent;
    if (v && typeof v === 'object' && typeof v.runId === 'string' && typeof v.project === 'string') {
      return renderDispatchMessage(v);
    }
  } catch {
    // fall through
  }
  return payloadJson;
}
