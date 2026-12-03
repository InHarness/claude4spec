import { describe, expect, it } from 'vitest';
import { listWorkflowInputRuns, type WorkflowInputRunsDeps } from './workflow-input-runs.js';
import type { RemoteRunPlanRow, RemoteRunRegistry } from './remote-run-registry.js';
import { WORKFLOW_INPUT_RUN_STATE_UNKNOWN } from '../../shared/workflow-runs.js';

/** 2.1.113 — endpoint `get-api-workflow-runs`: the Runs with a workflow input of the project. */
const RUN_A = '01jb3k9x7q2m4n5p6r8s0t1v2a';
const RUN_B = '01jb3k9x7q2m4n5p6r8s0t1v2b';

function registryWith(rows: RemoteRunPlanRow[]): RemoteRunRegistry {
  return {
    insert: () => {},
    delete: () => {},
    hostOf: () => null,
    get: () => null,
    listBriefRuns: () => [],
    listPlanRuns: (projectId) => rows.filter((r) => r.projectId === projectId),
  };
}

const row = (runId: string, hostId: string): RemoteRunPlanRow => ({
  runId,
  hostId,
  parentRunId: null,
  projectId: 'spec',
  planPath: 'p.md',
  createdAt: '2026-12-01T00:00:00.000Z',
});

function deps(over: Partial<WorkflowInputRunsDeps> = {}): WorkflowInputRunsDeps {
  return {
    projectId: 'spec',
    workspace: () => ({ home: '.' }),
    registry: () => registryWith([row(RUN_A, 'h_a'), row(RUN_B, 'h_b')]),
    hosts: () => [{ id: 'a', name: 'name-a', hostId: 'h_a' }],
    read: async (runId) => {
      if (runId === RUN_B) throw new Error('host unreachable');
      return { state: 'finished', outcome: 'done' };
    },
    ...over,
  };
}

describe('listWorkflowInputRuns (get-api-workflow-runs `runs`)', () => {
  it('[entity:get-api-workflow-runs] lists the plan Runs of the project with the state from the host; a host that does not answer gives the unknown state, not a refusal', async () => {
    const runs = await listWorkflowInputRuns(deps());
    expect(runs).toEqual([
      {
        runId: RUN_A,
        input: { kind: 'plan', projectId: 'spec', path: 'p.md' },
        host: { hostId: 'h_a', id: 'a', name: 'name-a' },
        state: 'finished',
        outcome: 'done',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
      {
        runId: RUN_B,
        input: { kind: 'plan', projectId: 'spec', path: 'p.md' },
        host: { hostId: 'h_b', id: null, name: null },
        state: WORKFLOW_INPUT_RUN_STATE_UNKNOWN,
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ]);
  });

  it('gives no Runs without a workspace home, or for another project', async () => {
    expect(await listWorkflowInputRuns(deps({ workspace: () => ({}) }))).toEqual([]);
    expect(await listWorkflowInputRuns(deps({ projectId: 'other' }))).toEqual([]);
  });

  it('does not read a finished Run again', async () => {
    const finalStates = new Map();
    let reads = 0;
    const d = deps({
      finalStates,
      read: async () => {
        reads++;
        return { state: 'finished', outcome: 'done' };
      },
    });
    await listWorkflowInputRuns(d);
    await listWorkflowInputRuns(d);
    expect(reads).toBe(2);
  });
});
