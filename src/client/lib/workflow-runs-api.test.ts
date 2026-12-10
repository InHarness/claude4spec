/**
 * M66 L5 `Stan` + 2.1.139 (M17 L5 m17ui001) — the event map of the workflow
 * runs client: a `file:changed` in the root of kind `workflow-runs`
 * invalidates the list and detail prefixes and the create-release window's
 * `['workflow-run-locks']`; any other event or root invalidates nothing.
 */
import { describe, expect, it } from 'vitest';
import {
  WORKFLOW_RUN_DETAIL_PREFIX,
  WORKFLOW_RUN_LOCKS_KEY,
  WORKFLOW_RUNS_LIST_PREFIX,
  WORKFLOW_RUNS_ROOT_ID,
  workflowRunInvalidationFor,
} from './workflow-runs-api.js';

describe('workflowRunInvalidationFor (2.1.139)', () => {
  it('[section:m17ui001] a file:changed in the root of kind workflow-runs invalidates [workflow-run-locks] next to the two prefixes', () => {
    const keys = workflowRunInvalidationFor({ kind: 'file:changed', rootId: WORKFLOW_RUNS_ROOT_ID });
    expect(keys).toEqual([WORKFLOW_RUN_DETAIL_PREFIX, WORKFLOW_RUNS_LIST_PREFIX, WORKFLOW_RUN_LOCKS_KEY]);
    expect(keys).toContainEqual(['workflow-run-locks']);
  });

  it('[section:m17ui001] a file:changed in a root of another kind invalidates nothing', () => {
    expect(workflowRunInvalidationFor({ kind: 'file:changed', rootId: 'pages' })).toEqual([]);
  });

  it('[section:m17ui001] another event kind or a missing rootId invalidates nothing', () => {
    expect(workflowRunInvalidationFor({ kind: 'file:deleted', rootId: WORKFLOW_RUNS_ROOT_ID })).toEqual([]);
    expect(workflowRunInvalidationFor({ kind: 'file:changed' })).toEqual([]);
  });
});
