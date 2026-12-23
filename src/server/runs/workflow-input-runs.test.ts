import { describe, expect, it } from 'vitest';
import { listWorkflowInputRuns, type WorkflowInputRunsDeps } from './workflow-input-runs.js';
import type { RemoteRunArtifactRow, RemoteRunRegistry } from './remote-run-registry.js';
import { WORKFLOW_INPUT_RUN_STATE_UNKNOWN } from '../../shared/workflow-runs.js';

/** 2.1.113 — endpoint `get-api-workflow-runs`: the Runs with a workflow input of the project. */
const RUN_A = '01jb3k9x7q2m4n5p6r8s0t1v2a';
const RUN_B = '01jb3k9x7q2m4n5p6r8s0t1v2b';

/** The registry gives the rows newest first, as `listArtifactRuns` does. */
function registryWith(rows: RemoteRunArtifactRow[]): RemoteRunRegistry {
  return {
    insert: () => {},
    delete: () => {},
    hostOf: () => null,
    get: () => null,
    listArtifactRuns: (projectId) =>
      rows.filter((r) => r.projectId === projectId).sort((a, b) => (a.createdAt === b.createdAt ? 0 : a.createdAt < b.createdAt ? 1 : -1)),
    listWindow: () => [],
    count: () => rows.length,
    getOutcome: () => null,
    insertOutcome: () => false,
    deleteOutcome: () => {},
  };
}

const row = (runId: string, hostId: string): RemoteRunArtifactRow => ({
  runId,
  hostId,
  parentRunId: null,
  projectId: 'spec',
  workflow: 'plan-execution',
  artifactKind: 'plan',
  artifactProjectId: 'spec',
  artifactPath: 'p.md',
  resumeId: null,
  taskVersion: 1,
  progressRequested: null,
  createdAt: '2026-12-01T00:00:00.000Z',
});

const briefRow = (runId: string, projectId: string, path: string, createdAt: string): RemoteRunArtifactRow => ({
  ...row(runId, 'h_a'),
  projectId,
  workflow: 'brief-implementation',
  artifactKind: 'brief',
  artifactProjectId: 'app-spec',
  artifactPath: path,
  createdAt,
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
      },
      {
        runId: RUN_B,
        input: { kind: 'plan', projectId: 'spec', path: 'p.md' },
        host: { hostId: 'h_b', id: null, name: null },
        state: WORKFLOW_INPUT_RUN_STATE_UNKNOWN,
      },
    ]);
    // 2.1.167: a Run element carries no time field of its own — the `runId` encodes it.
    for (const r of runs) expect(r).not.toHaveProperty('createdAt');
  });

  it('[section:x3t8r0bg] [section:92k7635u] [entity:get-run] 2.1.115: a Run implementing a brief of this Codebase project is listed with the brief as its workflow input (the spec project and the brief path), newest first among the plan Runs', async () => {
    const RUN_C = '01jb3k9x7q2m4n5p6r8s0t1v2c';
    const RUN_D = '01jb3k9x7q2m4n5p6r8s0t1v2d';
    const runs = await listWorkflowInputRuns(
      deps({
        projectId: 'code',
        registry: () =>
          registryWith([
            { ...row(RUN_A, 'h_a'), projectId: 'code', artifactProjectId: 'code', createdAt: '2026-12-01T00:00:00.000Z' },
            briefRow(RUN_C, 'code', 'b1.md', '2026-12-02T00:00:00.000Z'),
            briefRow(RUN_D, 'other', 'b2.md', '2026-12-02T00:00:00.000Z'),
          ]),
      }),
    );
    expect(runs.map((r) => [r.runId, r.input])).toEqual([
      [RUN_C, { kind: 'brief', projectId: 'app-spec', path: 'b1.md' }],
      [RUN_A, { kind: 'plan', projectId: 'code', path: 'p.md' }],
    ]);
    expect(runs[0]).toMatchObject({ host: { hostId: 'h_a', id: 'a', name: 'name-a' }, state: 'finished', outcome: 'done' });
  });

  it('[entity:get-api-workflow-runs] [section:4e4yjrq8] 2.1.116: lists only the Remote Runs whose artifact from `task` is the input of a workflow this project has', async () => {
    const RUN_C = '01jb3k9x7q2m4n5p6r8s0t1v2c';
    const RUN_E = '01jb3k9x7q2m4n5p6r8s0t1v2e';
    const registry = () =>
      registryWith([
        { ...row(RUN_A, 'h_a'), projectId: 'code', artifactProjectId: 'code', createdAt: '2026-12-01T00:00:00.000Z' },
        briefRow(RUN_C, 'code', 'b1.md', '2026-12-02T00:00:00.000Z'),
        { ...briefRow(RUN_E, 'code', 'x.md', '2026-12-03T00:00:00.000Z'), workflow: 'other', artifactKind: 'patch' },
      ]);
    const briefsOnly = await listWorkflowInputRuns(deps({ projectId: 'code', registry, inputKinds: () => new Set(['brief']) }));
    expect(briefsOnly.map((r) => [r.runId, r.input])).toEqual([[RUN_C, { kind: 'brief', projectId: 'app-spec', path: 'b1.md' }]]);
    const both = await listWorkflowInputRuns(deps({ projectId: 'code', registry, inputKinds: () => new Set(['brief', 'plan']) }));
    expect(both.map((r) => r.runId)).toEqual([RUN_C, RUN_A]);
    expect(await listWorkflowInputRuns(deps({ projectId: 'code', registry, inputKinds: () => new Set() }))).toEqual([]);
  });

  it('[entity:get-api-workflow-runs] [section:zayvd1h0] 2.1.129: a Remote Run ordered with the artifact-kind key (`briefs`) is listed for the declared input kind `brief`; another kind (`patches`) is not', async () => {
    const RUN_C = '01jb3k9x7q2m4n5p6r8s0t1v2c';
    const RUN_E = '01jb3k9x7q2m4n5p6r8s0t1v2e';
    const registry = () =>
      registryWith([
        { ...briefRow(RUN_C, 'code', 'b1.md', '2026-12-02T00:00:00.000Z'), artifactKind: 'briefs' },
        { ...briefRow(RUN_E, 'code', 'x.md', '2026-12-03T00:00:00.000Z'), workflow: 'other', artifactKind: 'patches' },
      ]);
    const runs = await listWorkflowInputRuns(deps({ projectId: 'code', registry, inputKinds: () => new Set(['brief']) }));
    expect(runs.map((r) => [r.runId, r.input])).toEqual([[RUN_C, { kind: 'briefs', projectId: 'app-spec', path: 'b1.md' }]]);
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
