/**
 * 2.2.30 — M66 (Workflow Runs) `r3tnjzdv`: the stage tree built from an
 * overview projection supplied from outside (with the caller's run state) or
 * from a run file. Covers ac-wezel-running-w-projekcji-przegladu-p,
 * ac-instancja-ucieta-budzetem-projekcji-m,
 * ac-instancja-nieznanego-typu-wezla-ma-w,
 * ac-gdy-opisu-workflowu-po-releasesha-nie and the three refusals (size,
 * `$schemaVersion`, shape).
 */
import { describe, expect, it } from 'vitest';
import { buildStageTree, STAGE_STATUS_INTERRUPTED, STAGE_TREE_MAX_CONTENT_BYTES } from './run-stage-tree.js';
import type { WorkflowDescriptionSource } from './workflow-candidates.js';
import type { WorkflowRunFile } from '../../shared/workflow-runs.js';

const RELEASE_SHA = 'a'.repeat(40);

/** A loop around an agent and a commit, then the end. */
const DESCRIPTION = {
  $schema: 'c4s-workflow/1',
  description: 'Stage tree demo.',
  inputs: { artifact: { type: 'artifact', kind: 'plans' } },
  commitRepository: 'spec',
  entry: 'rounds',
  nodes: {
    rounds: {
      type: 'loop',
      max: 3,
      body: {
        entry: 'work',
        nodes: {
          work: { type: 'context-agent', contextType: 'chat', prompt: 'Work.', result: { type: 'object', properties: {} } },
          save: { type: 'commit', subject: 'work' },
        },
        edges: [
          { from: 'work', port: 'next', to: 'save' },
          { from: 'save', port: 'next', to: '@break' },
        ],
      },
    },
    done: { type: 'end', reason: 'finished' },
  },
  edges: [{ from: 'rounds', port: 'next', to: 'done' }],
};

/** `demo-flow` released at {@link RELEASE_SHA}; any other SHA is not in the history. */
const SOURCE: WorkflowDescriptionSource = {
  async read(workflowProject, version) {
    if (workflowProject !== 'demo-flow') return { kind: 'not-found' };
    if (version.kind !== 'sha' || version.sha !== RELEASE_SHA) return { kind: 'not-released' };
    return { kind: 'read', release: 'v1', releaseSha: RELEASE_SHA, file: { kind: 'ok', content: JSON.stringify(DESCRIPTION), truncated: false } };
  },
};

function projection(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    $schemaVersion: 3,
    id: 'run-1',
    workflowProject: 'demo-flow',
    release: 'v1',
    releaseSha: RELEASE_SHA,
    baseSha: 'b'.repeat(40),
    createdAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'tester',
    input: { kind: 'plans', projectId: 'p', path: 'x.md' },
    cursor: 'rounds[0]/save',
    waiting: null,
    decisions: [],
    done: false,
    state: 'running',
    truncated: false,
    nodes: [
      { path: 'rounds', status: 'running', round: 0, size: 11 },
      { path: 'rounds[0]/work', status: 'done', attempt: 1, size: 30, result: { status: 'finished', note: 'ok' } },
      { path: 'rounds[0]/save', status: 'running', size: 0 },
    ],
    ...overrides,
  };
}

const build = (body: unknown, state: 'running' | 'waiting' | 'interrupted' | 'done' = 'running', source: WorkflowDescriptionSource | undefined = SOURCE) =>
  buildStageTree({ kind: 'projection', content: typeof body === 'string' ? body : JSON.stringify(body), state }, source);

describe('buildStageTree from an overview projection', () => {
  it('gives rows in execution order with Presentation labels, data and the container flag', async () => {
    const out = await build(projection());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.rows).toEqual([
      { path: 'rounds', status: 'running', label: 'loop', data: { round: 0 }, container: true, omitted: false },
      { path: 'rounds[0]/work', status: 'done', label: 'context-agent · chat', data: { status: 'finished' }, container: false, omitted: false },
      { path: 'rounds[0]/save', status: 'running', label: 'commit', container: false, omitted: false },
    ]);
  });

  it('passes an unknown status verbatim', async () => {
    const out = await build(projection({ nodes: [{ path: 'rounds', status: 'paused-by-runner', size: 0 }] }));
    expect(out.ok && out.rows[0]!.status).toBe('paused-by-runner');
  });

  it('ac-wezel-running-w-projekcji-przegladu-p: a running node at a run state other than running is interrupted', async () => {
    for (const state of ['waiting', 'interrupted', 'done'] as const) {
      const out = await build(projection(), state);
      expect(out.ok).toBe(true);
      if (!out.ok) return;
      expect(out.rows.map((r) => r.status)).toEqual([STAGE_STATUS_INTERRUPTED, 'done', STAGE_STATUS_INTERRUPTED]);
    }
    // The projection's own `state` is not what decides — the caller's is.
    const running = await build(projection({ state: 'interrupted' }), 'running');
    expect(running.ok && running.rows[0]!.status).toBe('running');
  });

  it('ac-instancja-ucieta-budzetem-projekcji-m: a truncated instance keeps its status, with omitted and no data', async () => {
    const out = await build(
      projection({
        truncated: true,
        truncationHint: 'Retry with …',
        nodes: [
          { path: 'rounds', status: 'running', round: 0, size: 11 },
          { path: 'rounds[0]/work', status: 'done', size: 41200, truncated: true },
        ],
      }),
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.rows[1]).toEqual({ path: 'rounds[0]/work', status: 'done', label: 'work', container: false, omitted: true });
    expect(out.rows[1]).not.toHaveProperty('data');
  });

  it('ac-instancja-nieznanego-typu-wezla-ma-w: an instance whose node type is unknown is labelled by its node id', async () => {
    const out = await build(projection({ nodes: [{ path: 'rounds[0]/mystery', status: 'done', size: 2, result: { x: 1 } }] }));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.rows).toEqual([{ path: 'rounds[0]/mystery', status: 'done', label: 'mystery', container: false, omitted: false }]);
  });

  it('ac-gdy-opisu-workflowu-po-releasesha-nie: an unreadable description makes every label the node id', async () => {
    for (const out of [
      await build(projection({ releaseSha: 'c'.repeat(40) })),
      await buildStageTree({ kind: 'projection', content: JSON.stringify(projection()), state: 'running' }, undefined),
      await build(projection({ workflowProject: 'other-flow' })),
    ]) {
      expect(out.ok).toBe(true);
      if (!out.ok) return;
      expect(out.rows.map((r) => r.label)).toEqual(['rounds', 'work', 'save']);
      expect(out.rows.every((r) => r.data === undefined)).toBe(true);
      // Without the description a container is still told by its iterations.
      expect(out.rows.map((r) => r.container)).toEqual([true, false, false]);
    }
  });

  it('does not check id, workflowProject or releaseSha against anything', async () => {
    const out = await build(projection({ id: 'whatever', releaseSha: undefined, workflowProject: undefined }));
    expect(out.ok).toBe(true);
  });

  it('pins the size limit at the runner-side mirror read limit, 1048576 B', () => {
    // 2.2.33 — M66 `r3tnjzdv` states the value outright.
    expect(STAGE_TREE_MAX_CONTENT_BYTES).toBe(1048576);
  });

  it('accepts content of exactly the size limit and refuses one byte more', async () => {
    const base = JSON.stringify(projection({ createdBy: '' }));
    const pad = STAGE_TREE_MAX_CONTENT_BYTES - Buffer.byteLength(base, 'utf8');
    const atLimit = await build(projection({ createdBy: 'x'.repeat(pad) }));
    expect(atLimit.ok).toBe(true);
    const overLimit = await build(projection({ createdBy: 'x'.repeat(pad + 1) }));
    expect(overLimit.ok).toBe(false);
  });

  it('refuses content over the size limit', async () => {
    const big = projection({ createdBy: 'x'.repeat(STAGE_TREE_MAX_CONTENT_BYTES) });
    const out = await build(big);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.reason).toMatch(/over the limit/);
    expect(out).not.toHaveProperty('code');
  });

  it('accepts an envelope of $schemaVersion 3 or 4 — the run file reader\'s accepted set (2.2.47)', async () => {
    for (const version of [3, 4]) {
      const out = await build(projection({ $schemaVersion: version }));
      expect(out.ok).toBe(true);
    }
  });

  it('refuses an envelope whose $schemaVersion is outside 3, 4', async () => {
    for (const version of [2, 5, '3', '4', undefined]) {
      const out = await build(projection({ $schemaVersion: version }));
      expect(out.ok).toBe(false);
      if (out.ok) return;
      expect(out.reason).toMatch(/\$schemaVersion/);
    }
  });

  it('refuses a shape that does not match the overview projection', async () => {
    for (const body of [
      'not json',
      '[]',
      projection({ nodes: 'nope' }),
      projection({ nodes: [{ status: 'done' }] }),
      projection({ nodes: [{ path: 'rounds', status: 3 }] }),
      projection({ nodes: [{ path: 'rounds', status: 'done', truncated: 'yes' }] }),
      projection({ truncated: undefined }),
      projection({ id: 7 }),
      projection({ state: undefined }),
      projection({ state: 3 }),
      projection({ cursor: undefined }),
      projection({ cursor: 5 }),
      projection({ nodes: [{ path: 'rounds', status: 'done' }] }),
      projection({ nodes: [{ path: 'rounds', status: 'done', size: '4' }] }),
    ]) {
      const out = await build(body);
      expect(out.ok).toBe(false);
    }
    // A `null` cursor (a run with no current node) still matches.
    expect((await build(projection({ cursor: null }))).ok).toBe(true);
  });
});

describe('buildStageTree from a run file', () => {
  const file = (overrides: Partial<WorkflowRunFile> = {}): WorkflowRunFile => ({
    $schemaVersion: 3,
    id: 'run-2',
    workflowProject: 'demo-flow',
    release: 'v1',
    releaseSha: RELEASE_SHA,
    input: { kind: 'plans', projectId: 'p', path: 'x.md' },
    createdAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'tester',
    baseSha: 'b'.repeat(40),
    settings: {},
    cursor: null,
    nodes: {
      rounds: { status: 'done', round: 0 },
      'rounds[0]/work': { status: 'done', result: { status: 'finished' } },
      'rounds[0]/save': { status: 'done' },
      done: { status: 'done' },
    },
    waiting: null,
    decisions: [],
    done: true,
    ...overrides,
  });

  it('uses the computed state and puts the commit SHA from the trailers into the data', async () => {
    const out = await buildStageTree({ kind: 'file', file: file(), repoRoot: '/nonexistent', commitShas: new Map([['rounds[0]/save', 'd'.repeat(40)]]) }, SOURCE);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.state).toBe('done');
    expect(out.rows).toEqual([
      { path: 'rounds', status: 'done', label: 'loop', data: { round: 0 }, container: true, omitted: false },
      { path: 'rounds[0]/work', status: 'done', label: 'context-agent · chat', data: { status: 'finished' }, container: false, omitted: false },
      { path: 'rounds[0]/save', status: 'done', label: 'commit', data: { sha: 'd'.repeat(40) }, container: false, omitted: false },
      { path: 'done', status: 'done', label: 'end · finished', container: false, omitted: false },
    ]);
  });

  it('shows a running instance as interrupted when the computed state is not running', async () => {
    const f = file({ done: false, waiting: null, nodes: { rounds: { status: 'running', round: 0 }, 'rounds[0]/work': { status: 'running' } } });
    const out = await buildStageTree({ kind: 'file', file: f, repoRoot: '/nonexistent', state: 'interrupted' }, SOURCE);
    expect(out.ok && out.rows.map((r) => r.status)).toEqual([STAGE_STATUS_INTERRUPTED, STAGE_STATUS_INTERRUPTED]);
    const running = await buildStageTree({ kind: 'file', file: f, repoRoot: '/nonexistent', state: 'running' }, SOURCE);
    expect(running.ok && running.rows.map((r) => r.status)).toEqual(['running', 'running']);
  });
});
