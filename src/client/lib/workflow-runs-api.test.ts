/**
 * M66 L5 `Stan` + 2.1.139 (M17 L5 m17ui001) — the event map of the workflow
 * runs client: a `file:changed` in the root of kind `workflow-runs`
 * invalidates the list and detail prefixes and the create-release window's
 * `['workflow-run-locks']`; any other event or root invalidates nothing.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  WORKFLOW_RUN_ACTION_INVALIDATED_PREFIXES,
  WORKFLOW_RUN_DETAIL_PREFIX,
  WORKFLOW_RUN_LOCKS_KEY,
  WORKFLOW_RUNS_LIST_PREFIX,
  WORKFLOW_RUNS_POLL_MS,
  WORKFLOW_RUNS_ROOT_ID,
  WORKSPACE_WORKFLOW_RUNS_PREFIX,
  invalidateWorkflowRunQueries,
  workflowRunInvalidationFor,
  workflowRunsPollInterval,
} from './workflow-runs-api.js';
import type { WorkflowInputRunRow, WorkflowRunListRow, WorkflowRunState } from '../../shared/workflow-runs.js';

function row(id: string, state: WorkflowRunState): WorkflowRunListRow {
  return {
    id,
    workflowProject: 'wf',
    input: { kind: 'plans', projectId: 'app', path: 'p.md' },
    createdAt: '2026-12-01T10:00:00.000Z',
    state,
    commitCount: 0,
  } as WorkflowRunListRow;
}

function run(runId: string, state: string): WorkflowInputRunRow {
  return {
    runId,
    input: { kind: 'plans', projectId: 'app', path: 'p.md' },
    host: { hostId: 'h', id: null, name: null },
    state,
  } as WorkflowInputRunRow;
}

describe('workflowRunsPollInterval (2.2.43, M66 L5 k4f5501k „Stan”)', () => {
  it('[ac:ac-zapytanie-workflow-runs-rootid-z-wier] the list with a deferred row re-reads every 3 s', () => {
    expect(WORKFLOW_RUNS_POLL_MS).toBe(3000);
    expect(workflowRunsPollInterval({ data: [row('a', 'done'), row('b', 'deferred')], runs: [] })).toBe(3000);
  });

  it('[section:k4f5501k] the list with a local running row re-reads every 3 s', () => {
    expect(workflowRunsPollInterval({ data: [row('a', 'running')], runs: [] })).toBe(3000);
  });

  it('[section:k4f5501k] the list with a Run in a known non-terminal state re-reads; an unknown or final Run does not', () => {
    expect(workflowRunsPollInterval({ data: [row('a', 'done')], runs: [run('r', 'running')] })).toBe(3000);
    expect(workflowRunsPollInterval({ data: [row('a', 'done')], runs: [run('r', 'unknown')] })).toBe(false);
  });

  it('[section:k4f5501k] not-started, waiting, interrupted and done rows do not keep polling', () => {
    expect(
      workflowRunsPollInterval({
        data: [row('a', 'not-started'), row('b', 'waiting'), row('c', 'interrupted'), row('d', 'done')],
        runs: [],
      }),
    ).toBe(false);
    expect(workflowRunsPollInterval(undefined)).toBe(false);
  });

  it('[section:k4f5501k] the detail re-reads every 3 s at running and deferred, not otherwise', () => {
    expect(workflowRunsPollInterval({ state: 'running' })).toBe(3000);
    expect(workflowRunsPollInterval({ state: 'deferred' })).toBe(3000);
    expect(workflowRunsPollInterval({ state: 'not-started' })).toBe(false);
    expect(workflowRunsPollInterval({ state: 'waiting' })).toBe(false);
  });
});

describe('invalidateWorkflowRunQueries (2.2.43, M66 L5 k4f5501k „Stan”)', () => {
  it('[section:k4f5501k] a run action invalidates [workflow-run], [workflow-runs] and [workspace-workflow-runs]', () => {
    expect(WORKFLOW_RUN_ACTION_INVALIDATED_PREFIXES).toEqual([['workflow-run'], ['workflow-runs'], ['workspace-workflow-runs']]);
    const invalidateQueries = vi.fn(() => Promise.resolve());
    invalidateWorkflowRunQueries({ invalidateQueries } as never);
    expect(invalidateQueries.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      { queryKey: ['workflow-run'] },
      { queryKey: ['workflow-runs'] },
      { queryKey: ['workspace-workflow-runs'] },
    ]);
  });
});

describe('workflowRunInvalidationFor (2.1.139)', () => {
  it('[section:m17ui001] a file:changed in the root of kind workflow-runs invalidates [workflow-run-locks] next to the two prefixes', () => {
    const keys = workflowRunInvalidationFor({ kind: 'file:changed', rootId: WORKFLOW_RUNS_ROOT_ID });
    expect(keys).toEqual([WORKFLOW_RUN_DETAIL_PREFIX, WORKFLOW_RUNS_LIST_PREFIX, WORKSPACE_WORKFLOW_RUNS_PREFIX, WORKFLOW_RUN_LOCKS_KEY]);
    expect(keys).toContainEqual(['workflow-run-locks']);
  });

  it('[section:k4f5501k] a file:changed in the root of kind workflow-runs invalidates [workspace-workflow-runs] too', () => {
    const keys = workflowRunInvalidationFor({ kind: 'file:changed', rootId: WORKFLOW_RUNS_ROOT_ID });
    expect(keys).toContainEqual(['workspace-workflow-runs']);
    expect(keys).toContainEqual(['workflow-run']);
    expect(keys).toContainEqual(['workflow-runs']);
  });

  it('[section:m17ui001] a file:changed in a root of another kind invalidates nothing', () => {
    expect(workflowRunInvalidationFor({ kind: 'file:changed', rootId: 'pages' })).toEqual([]);
  });

  it('[section:m17ui001] another event kind or a missing rootId invalidates nothing', () => {
    expect(workflowRunInvalidationFor({ kind: 'file:deleted', rootId: WORKFLOW_RUNS_ROOT_ID })).toEqual([]);
    expect(workflowRunInvalidationFor({ kind: 'file:changed' })).toEqual([]);
  });
});
