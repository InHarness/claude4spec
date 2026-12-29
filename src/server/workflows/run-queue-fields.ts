/**
 * 2.2.43 — M66 "Odczyt pozycji" (`hh5isgym`), "Wyjście bez startu i jego ślad"
 * (`5mi1wft5`), dto `workflow-run-overview-response`: the one queue field of a
 * run read from its last start-queue entry, shared by every read that shows it
 * — the run lists and the detail of `/api/workflow-runs`, `view=operation`, and
 * `get_run_overview` in the agent's channel. One rule, one place.
 */
import type {
  WorkflowRunOverviewResponse,
  WorkflowRunQueueExitTrace,
  WorkflowRunQueuePosition,
} from '../../shared/workflow-runs.js';
import type { WorkflowRunQueue, WorkflowRunQueueEntry, WorkflowRunQueuePayload } from './run-queue.js';

/** What the queue field reads of the start-queue store: the place of a live entry, the payload of a trace. */
export type RunQueueFieldsStore = Pick<WorkflowRunQueue, 'aheadOf' | 'payloadOf'>;

/** The one queue field of a run — its position, its exit trace, or none. */
export interface WorkflowRunQueueFields {
  queuePosition?: WorkflowRunQueuePosition;
  queueExit?: WorkflowRunQueueExitTrace;
}

/**
 * The payload of a run in its owner project: `null` — none (an entry without a
 * payload reads as "none"); `undefined` — it cannot be read now (the owner
 * project has no ready context, whose slot DB holds it).
 */
export function readRunQueuePayload(
  store: Pick<WorkflowRunQueue, 'payloadOf'>,
  projectId: string,
  runId: string,
): WorkflowRunQueuePayload | null | undefined {
  try {
    return store.payloadOf(projectId, runId);
  } catch {
    return undefined;
  }
}

/**
 * The queue field of an entry (M66 `hh5isgym`): a live entry gives
 * `queuePosition { ahead, kind }` — `ahead` counts the live entries before it
 * in its repository queue, neighbouring projects' too, and names none of them;
 * a trace gives `queueExit { exit, code?, message? }`, the code and the message
 * only for `refused`, from the payload — the one passed in when already read,
 * otherwise read here (without it when it cannot be read now).
 */
export function queueFieldsOfEntry(
  store: RunQueueFieldsStore,
  entry: WorkflowRunQueueEntry | null | undefined,
  payload?: WorkflowRunQueuePayload | null,
): WorkflowRunQueueFields {
  if (!entry) return {};
  if (entry.exit === null) return { queuePosition: { ahead: store.aheadOf(entry) ?? 0, kind: entry.kind } };
  const queueExit: WorkflowRunQueueExitTrace = { exit: entry.exit };
  if (entry.exit === 'refused') {
    const read = payload === undefined ? readRunQueuePayload(store, entry.runProjectId, entry.runId) : payload;
    if (read?.refusalCode) queueExit.code = read.refusalCode;
    if (read?.refusalMessage) queueExit.message = read.refusalMessage;
  }
  return { queueExit };
}

/**
 * The overview with its queue field in the header, right after `state` and
 * `cursor` (M66 `hh5isgym`); unchanged without a queue field.
 */
export function withOverviewQueueFields(overview: WorkflowRunOverviewResponse, fields: WorkflowRunQueueFields): WorkflowRunOverviewResponse {
  if (!fields.queuePosition && !fields.queueExit) return overview;
  const source = overview as unknown as Record<string, unknown>;
  const keys = Object.keys(source).filter((k) => k !== 'queuePosition' && k !== 'queueExit');
  const after = Math.max(keys.indexOf('state'), keys.indexOf('cursor'));
  const out: Record<string, unknown> = {};
  if (after < 0) Object.assign(out, fields);
  keys.forEach((key, i) => {
    out[key] = source[key];
    if (i === after) Object.assign(out, fields);
  });
  return out as unknown as WorkflowRunOverviewResponse;
}

/**
 * 2.2.43 (dto `workflow-run-overview-response`, M66 `hh5isgym`): the overview
 * of a run without a file — a queued new start (`deferred`) or the trace of its
 * exit without start (`not-started`): the header alone, `id`, `state` and its
 * one queue field, without `cursor` and without a report, with empty `nodes`.
 */
export function queuedRunOverview(runId: string, entry: WorkflowRunQueueEntry, store: RunQueueFieldsStore): WorkflowRunOverviewResponse {
  return {
    id: runId,
    state: entry.exit === null ? 'deferred' : 'not-started',
    ...queueFieldsOfEntry(store, entry),
    nodes: [],
    truncated: false,
  };
}
