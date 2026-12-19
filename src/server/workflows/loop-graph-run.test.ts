/**
 * 2.1.129 — M66 (Workflow Runs), through the public entry of the loop
 * (`startWorkflowRun`) over a small description:
 *
 *  - `g7e2ozoz`: a failed stop commit of a `waiting` gives `waiting: unclear-state` with
 *    the error and the original question, written and committed once more —
 *    exactly one retry; a second failure is only logged and the run stays in
 *    `waiting: unclear-state`. The working layer goes back to the tree after
 *    every attempt;
 *  - `surkms5e`, `vhzwphy5`: a resume of an `interrupted` run on the same
 *    machine after a restart of the server — a fresh process memory, the
 *    snapshot before the interrupted instance read from the working layer of
 *    the run file — starts the instance anew in a fresh sub-thread when only an
 *    earlier agent of the same iteration changed files, and waits with
 *    `unclear-state` when a file changed after the instance's snapshot.
 *
 * Real git over a temporary repository; the agent turn is a stub.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectlessGit } from '../services/git.js';
import type { OpenThreadAndRunTurnInput } from '../services/server-turn.js';
import { STEP_CLOSE, STOP_INTERRUPTED, STOP_WAITING, TRAILER_STEP, TRAILER_STOP, TRAILER_WORKFLOW_RUN, type WorkflowRunFile } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { takeTreeSnapshot } from './posture.js';
import { PendingWorkflowResults } from './role-results.js';
import { newWorkflowRunFile, readWorkflowRunFile, writeWorkflowRunFile } from './run-file.js';
import { changedPaths } from './run-git.js';
import { requestLoopRunStop, resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';
import { TEST_WORKFLOW_RELEASE, TEST_WORKFLOW_RELEASE_SHA, testWorkflowDescription, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'a'; // the input's file name (M66 1rjdg8u6)
const RUN_FILE = `${RUNS_DIR}/${RUN_ID}.json`;
const INPUT = { kind: 'plans', projectId: 'p', path: 'a.md' };

const role = (name: string, kind: WorkflowRole['kind']): WorkflowRole => ({
  name,
  kind,
  contextType: 'chat',
  pinnedArtifact: null,
  instructions: { kind: 'template', snippet: `${name}-template`, template: `Do the ${name} work.` },
  roleTools: [],
  resultSchema: { snippet: `${name}-result`, validate: () => [] },
  verdicts: null,
});

/** The engine declaration that executes the test descriptions (a `spec` workflow on a plan). */
const DECL: WorkflowDeclaration = {
  workflow: { name: 'demo-flow', input: { kind: 'plan', project: 'spec' }, commitRepository: 'spec', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('executor', 'writing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

const agent = (prompt: string) => ({ type: 'context-agent', contextType: 'chat', prompt, result: { type: 'object', properties: {} } });

/** A `wait` node at the entry: the run waits with `confirm` before anything else. */
const WAIT_DESCRIPTION = testWorkflowDescription(DECL, {
  entry: 'ask',
  nodes: { ask: { type: 'wait', reason: 'confirm', question: 'Go on with the plan?' }, done: { type: 'end' } },
  edges: [{ from: 'ask', port: 'answer', to: 'done' }],
});

/** Two agents of one iteration (the top-level graph): `first`, then `second`, then their commit (M66 j50xaclv). */
const TWO_AGENTS = testWorkflowDescription(DECL, {
  entry: 'first',
  nodes: { first: agent('First.'), second: agent('Second.'), save: { type: 'commit', subject: 'Save the work' }, done: { type: 'end' } },
  edges: [
    { from: 'first', port: 'next', to: 'second' },
    { from: 'second', port: 'next', to: 'save' },
    { from: 'save', port: 'next', to: 'done' },
    { from: 'save', port: 'empty', to: 'done' },
  ],
});

/** The typical end of a graph: an agent, its commit, the end. */
const AGENT_COMMIT_END = testWorkflowDescription(DECL, {
  entry: 'work',
  nodes: { work: agent('Work.'), save: { type: 'commit', subject: 'Save the work' }, done: { type: 'end', reason: 'finished' } },
  edges: [
    { from: 'work', port: 'next', to: 'save' },
    { from: 'save', port: 'next', to: 'done' },
  ],
});

let dir: string;
let turns: OpenThreadAndRunTurnInput[];
let logs: string[];

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
}

function runsRoot() {
  return { rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) };
}

function project(description: Record<string, unknown>): WorkflowStartProject {
  const root = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const roots = {
    byKind: (kind: string) => (kind === 'workflow-runs' ? [root] : []),
    list: () => [root],
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: 'p',
    projectDir: dir,
    roots,
    capabilities: { has: () => true },
    repoRootFor: () => dir,
    readSetting: () => undefined,
    workflowSource: testWorkflowSource([DECL], { [DECL.workflow.name]: description }),
  };
}

/** The deps of a fresh process: a new memory, nothing remembered of the run. */
function deps(over: Partial<WorkflowLoopDeps> = {}): WorkflowLoopDeps {
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    results: new PendingWorkflowResults(),
    memory: new WorkflowLoopMemory(),
    workflowThreads: { findByRunPath: () => null, create: () => 'wf-thread', markSettled: () => {} },
    log: (message) => logs.push(message),
    runTurn: async (input) => {
      turns.push(input);
      throw new Error('no turn is expected in this case');
    },
    ...over,
  };
}

/** The git of the loop whose `commitPaths` fails the first `failures` times, then commits for real. */
function failingCommits(failures: number): { git: NonNullable<WorkflowLoopDeps['git']>; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    git: {
      changedPaths,
      commitPaths: async (root, opts) => {
        calls++;
        if (calls <= failures) return { status: 'error', message: `index.lock exists (attempt ${calls})` };
        return projectlessGit.commitPaths(root, opts);
      },
    } as NonNullable<WorkflowLoopDeps['git']>,
  };
}

function committedRunFile(): WorkflowRunFile {
  return JSON.parse(gitIn('show', `HEAD:${RUN_FILE}`)) as WorkflowRunFile;
}

beforeEach(() => {
  resetLoopLocksForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-graph-run-'));
  fs.mkdirSync(path.join(dir, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;\n');
  gitIn('add', 'a.ts');
  gitIn('commit', '-q', '-m', 'initial');
  turns = [];
  logs = [];
});

afterEach(() => {
  resetLoopLocksForTests();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('a failed stop commit of a `waiting` (M66 g7e2ozoz)', () => {
  it('gives `waiting: unclear-state` with the error and the original question, committed by exactly one retry; the working layer goes back to the tree', async () => {
    const commits = failingCommits(1);
    const started = await startWorkflowRun(project(WAIT_DESCRIPTION), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps({ git: commits.git }));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });

    // The first commit failed, the one retry went in.
    expect(commits.calls()).toBe(2);
    expect(logs.some((m) => m.includes('the stop commit of the waiting failed: index.lock exists (attempt 1)'))).toBe(true);
    expect(logs.some((m) => m.includes('failed again'))).toBe(false);

    // The stop commit carries `unclear-state`, its question the error and the original question.
    expect(gitIn('log', '-1', '--format=%s').trim()).toBe('Zatrzymanie: unclear-state w ask');
    expect(gitIn('log', '-1', '--format=%B')).toContain(`${TRAILER_STEP}: ask`);
    expect(gitIn('log', '-1', '--format=%B')).toContain(`${TRAILER_STOP}: ${STOP_WAITING}`);
    expect(gitIn('log', '-1', '--format=%B')).toContain(`${TRAILER_WORKFLOW_RUN}: ${RUN_ID}`);
    const committed = committedRunFile();
    expect(committed.waiting).toMatchObject({ at: 'ask', reason: 'unclear-state' });
    expect(committed.waiting!.question).toContain('index.lock exists (attempt 1)');
    expect(committed.waiting!.question).toContain('Go on with the plan?');
    // The durable layer only: the instance in progress is not in the commit.
    expect(committed.nodes.ask).toBeUndefined();

    // The working layer is back in the tree, with the same `waiting`.
    const working = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    expect(working.waiting).toEqual(committed.waiting);
    expect(working.nodes.ask).toEqual({ status: 'running' });
    expect(working.cursor).toBe('ask');
  });

  it('two failures in a row are only logged: the run stays in `waiting: unclear-state`, with no commit', async () => {
    const commits = failingCommits(2);
    const head = gitIn('rev-parse', 'HEAD').trim();
    const started = await startWorkflowRun(project(WAIT_DESCRIPTION), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps({ git: commits.git }));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });

    expect(commits.calls()).toBe(2);
    expect(logs.some((m) => m.includes('the stop commit of the waiting failed again: index.lock exists (attempt 2)'))).toBe(true);
    expect(gitIn('rev-parse', 'HEAD').trim()).toBe(head);

    const working = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    expect(working.waiting).toMatchObject({ at: 'ask', reason: 'unclear-state' });
    expect(working.waiting!.question).toContain('index.lock exists (attempt 1)');
    expect(working.waiting!.question).toContain('Go on with the plan?');
    // The working layer, not the durable one, is what stays in the tree.
    expect(working.nodes.ask).toEqual({ status: 'running' });
  });
});

describe('`finishedAt` of the run file (M66 vhzwphy5, st109le9, vig1wpm2)', () => {
  const CLOSED_AT = new Date('2026-12-19T10:00:00.000Z');

  /** An agent turn that changes `a.ts` and hands the result of `work`. */
  function working(results: PendingWorkflowResults, after?: () => void): WorkflowLoopDeps['runTurn'] {
    return async (input) => {
      turns.push(input);
      const threadId = `sub-${turns.length}`;
      fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 2;\n');
      results.submit(threadId, { node: 'work', path: 'work', status: 'finished', result: { status: 'finished' } });
      after?.();
      return { threadId, outcome: { status: 'completed' } };
    };
  }

  it('the closing writes `finishedAt` together with `done: true` and `endReason`, and the close commit carries it', async () => {
    const results = new PendingWorkflowResults();
    const started = await startWorkflowRun(
      project(AGENT_COMMIT_END),
      { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT },
      deps({ results, now: () => CLOSED_AT, runTurn: working(results) }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const file = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    expect(file).toMatchObject({ $schemaVersion: 3, done: true, endReason: 'finished', finishedAt: CLOSED_AT.toISOString() });
    expect(gitIn('log', '-1', '--format=%B')).toContain(`${TRAILER_STEP}: ${STEP_CLOSE}`);
    expect(committedRunFile()).toMatchObject({ done: true, endReason: 'finished', finishedAt: CLOSED_AT.toISOString() });
  });

  it('`waiting` leaves it absent', async () => {
    const started = await startWorkflowRun(project(WAIT_DESCRIPTION), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps({ now: () => CLOSED_AT }));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'confirm' });
    const file = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    expect(file.done).toBe(false);
    expect(file).not.toHaveProperty('finishedAt');
    expect(committedRunFile()).not.toHaveProperty('finishedAt');
  });

  it('a stop (`interrupted` with its stop commit) leaves it absent', async () => {
    const results = new PendingWorkflowResults();
    const started = await startWorkflowRun(
      project(AGENT_COMMIT_END),
      { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT },
      deps({ results, now: () => CLOSED_AT, runTurn: working(results, () => requestLoopRunStop(dir, RUN_ID)) }),
    );
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted', stopped: 'stop' });
    const file = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    expect(file.done).toBe(false);
    expect(file).not.toHaveProperty('finishedAt');
  });

  it('`interrupted` after an error leaves it absent', async () => {
    const started = await startWorkflowRun(
      project(AGENT_COMMIT_END),
      { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT },
      deps({ now: () => CLOSED_AT, runTurn: async () => { throw new Error('the turn broke'); } }),
    );
    const end = await started.run;
    expect(end.state).not.toBe('done');
    const file = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    expect(file.done).toBe(false);
    expect(file).not.toHaveProperty('finishedAt');
  });
});

describe('resume on the same machine after a restart of the server (M66 surkms5e, vhzwphy5)', () => {
  async function snapshot(): Promise<Record<string, string>> {
    const taken = await takeTreeSnapshot({ runFile: RUN_FILE, excluded: [] }, dir);
    if (!taken.ok) throw new Error(taken.message);
    return taken.snapshot;
  }

  /**
   * A run interrupted in `second`: `first` finished and changed `a.ts` without
   * a commit (no plan mode), then the loop took the snapshot before `second`
   * into the working layer and the server stopped. Nothing is in a process.
   */
  async function interruptedInSecond(): Promise<void> {
    const file = newWorkflowRunFile({
      id: RUN_ID,
      workflowProject: DECL.workflow.name,
      source: { release: TEST_WORKFLOW_RELEASE, releaseSha: TEST_WORKFLOW_RELEASE_SHA },
      input: INPUT,
      createdBy: 'me',
      baseSha: gitIn('rev-parse', 'HEAD').trim(),
      settings: {},
    });
    file.treeSnapshot = await snapshot();
    file.nodes.first = { status: 'done', result: {} };
    fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 2;\n');
    file.cursor = 'second';
    file.nodes.second = { status: 'running', attempt: 1 };
    file.instanceSnapshot = { at: 'second', files: await snapshot() };
    writeWorkflowRunFile(runsRoot(), file);
  }

  /** A start of the input whose run exists resumes it (`interrupted` → `running`). */
  const resume = (d: WorkflowLoopDeps) =>
    startWorkflowRun(project(TWO_AGENTS), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, d);

  it('an earlier agent\'s uncommitted change gives no `unclear-state`: the instance starts anew in a fresh sub-thread', async () => {
    await interruptedInSecond();
    const started = await resume(
      deps({
        runTurn: async (input) => {
          turns.push(input);
          // Leave at the checkpoint after the turn, so the case ends here.
          requestLoopRunStop(dir, RUN_ID);
          return { threadId: 'sub-1', outcome: { status: 'completed' } };
        },
      }),
    );
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted', stopped: 'stop' });

    expect(turns).toHaveLength(1);
    expect(turns[0]!.thread).toMatchObject({ workflowStepPin: { runPath: `${RUN_ID}.json`, node: 'second', path: 'second' } });
    expect(turns[0]!.thread).not.toHaveProperty('threadId');
    const file = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    expect(file.waiting).toBeNull();
    expect(file.nodes.first).toMatchObject({ status: 'done' });
  });

  it('a stop between two nodes (after the agent\'s result, before the next node) resumes into the next node instead of closing the run', async () => {
    const results = new PendingWorkflowResults();
    let armed = false;
    const git = {
      changedPaths: async (root: string, paths: string[]) => {
        // The stop lands after the checkpoint that follows the turn: in the posture after the agent.
        if (armed) {
          armed = false;
          requestLoopRunStop(dir, RUN_ID);
        }
        return changedPaths(root, paths);
      },
      commitPaths: projectlessGit.commitPaths,
    } as NonNullable<WorkflowLoopDeps['git']>;
    const first = await startWorkflowRun(
      project(TWO_AGENTS),
      { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT },
      deps({
        git,
        results,
        runTurn: async (input) => {
          turns.push(input);
          const threadId = `sub-${turns.length}`;
          results.submit(threadId, { node: 'first', path: 'first', status: 'finished', result: { status: 'finished' } });
          armed = true;
          return { threadId, outcome: { status: 'completed' } };
        },
      }),
    );
    await expect(first.run).resolves.toMatchObject({ state: 'interrupted', stopped: 'stop' });
    expect(turns).toHaveLength(1);
    const stoppedFile = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    expect(stoppedFile.nodes.first).toMatchObject({ status: 'done' });
    expect(stoppedFile.cursor).toBe('second');
    expect(stoppedFile.done).toBe(false);

    const resumed = await resume(
      deps({
        runTurn: async (input) => {
          turns.push(input);
          requestLoopRunStop(dir, RUN_ID);
          return { threadId: 'sub-r', outcome: { status: 'completed' } };
        },
      }),
    );
    await expect(resumed.run).resolves.toMatchObject({ state: 'interrupted', stopped: 'stop' });
    expect(turns).toHaveLength(2);
    expect(turns[1]!.thread).toMatchObject({ workflowStepPin: { node: 'second', path: 'second' } });
    const file = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    expect(file.done).toBe(false);
    expect(file.endReason ?? null).toBeNull();
  });

  it('a stop during the commit before `end` leaves the run `interrupted` with the cursor on `end`, and the resume closes it (M66 4933sord)', async () => {
    const results = new PendingWorkflowResults();
    const git = {
      changedPaths,
      commitPaths: async (root: string, opts: Parameters<typeof projectlessGit.commitPaths>[1]) => {
        // The stop lands while the commit node's commit is in progress.
        if (opts.trailers?.[TRAILER_STEP] === 'save') requestLoopRunStop(dir, RUN_ID);
        return projectlessGit.commitPaths(root, opts);
      },
    } as NonNullable<WorkflowLoopDeps['git']>;
    const first = await startWorkflowRun(
      project(AGENT_COMMIT_END),
      { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT },
      deps({
        git,
        results,
        runTurn: async (input) => {
          turns.push(input);
          const threadId = `sub-${turns.length}`;
          fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 2;\n');
          results.submit(threadId, { node: 'work', path: 'work', status: 'finished', result: { status: 'finished' } });
          return { threadId, outcome: { status: 'completed' } };
        },
      }),
    );
    await expect(first.run).resolves.toMatchObject({ state: 'interrupted', stopped: 'stop' });
    expect(turns).toHaveLength(1);
    expect((await first.report).outcome).toBe('partial');
    // The commit of `save` went in, then the stop commit at the cursor (M66 vig1wpm2): the cursor moved on to
    // `done` after `save`'s commit, so the durable layer of the run file differs from HEAD and the stop commit
    // always goes in; the run did not close.
    const head = gitIn('log', '-1', '--format=%B');
    expect(head).toContain(`${TRAILER_STOP}: ${STOP_INTERRUPTED}`);
    expect(head).toContain(`${TRAILER_STEP}: done`);
    expect(head).not.toMatch(/^run /);
    const beforeHead = gitIn('log', '-1', '--skip=1', '--format=%B');
    expect(beforeHead).toContain(`${TRAILER_STEP}: save`);
    expect(beforeHead).not.toContain(`${TRAILER_STOP}:`);
    const stoppedFile = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    expect(stoppedFile.done).toBe(false);
    expect(stoppedFile.cursor).toBe('done');
    expect(stoppedFile.nodes.save).toMatchObject({ status: 'done' });

    const resumed = await startWorkflowRun(project(AGENT_COMMIT_END), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps());
    await expect(resumed.run).resolves.toEqual({ state: 'done' });
    expect(turns).toHaveLength(1);
    const file = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    expect(file.done).toBe(true);
    expect(file.endReason).toBe('finished');
    expect(gitIn('log', '-1', '--format=%B')).toContain(`${TRAILER_STEP}: ${STEP_CLOSE}`);
  });

  it('a change made after the instance\'s snapshot gives `waiting: unclear-state` naming only that file, with no turn', async () => {
    await interruptedInSecond();
    fs.writeFileSync(path.join(dir, 'b.ts'), 'export const b = 1;\n');
    const started = await resume(deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });

    expect(turns).toEqual([]);
    const file = readWorkflowRunFile(runsRoot(), RUN_ID)!;
    expect(file.waiting).toMatchObject({ at: 'second', reason: 'unclear-state' });
    expect(file.waiting!.question).toContain('Files changed since its snapshot: b.ts.');
  });
});
