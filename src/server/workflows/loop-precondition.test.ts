/**
 * 2.1.139 — M66 (Workflow Runs), `surkms5e`, `g7e2ozoz`, `brh9rhj1`, and M28
 * `ezudoqef`, `296d0839`: the node precondition and the two locks, through the
 * public entry of the loop (`startWorkflowRun`):
 *
 *  - the precondition runs before an `end` node and before the closing step at
 *    the end of the top-level graph: HEAD moved by a commit touching the run's
 *    files is `waiting: unclear-state` there, no close commit; a descendant
 *    whose commits leave the run's files untouched closes the run; an answer to
 *    that `unclear-state` takes HEAD as expected and closes;
 *  - HEAD changed during a `context-agent` turn is `waiting: unclear-state`
 *    even when the new commit only touches the Remote Run records directory;
 *  - the loop lock (`run-state.ts`) is held for the whole run, while the M28
 *    repository lock is taken per commit only: during an agent turn it is free.
 *
 * Real git over a temporary repository; the agent turn is a stub.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GitService, projectlessGit } from '../services/git.js';
import { STEP_CLOSE, type WorkflowRunFile } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { readWorkflowRunFile } from './run-file.js';
import { changedPaths } from './run-git.js';
import { loopLockHolder, resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';
import { testWorkflowDescription, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'a'; // the input's file name (M66 1rjdg8u6)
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

const DECL: WorkflowDeclaration = {
  workflow: { name: 'precondition-flow', input: { kind: 'plan', project: 'spec' }, commitRepository: 'spec', runId: () => RUN_ID },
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

const RESULT_SCHEMA = { type: 'object', properties: {} };

/** The agent `work`, its commit `save`, then the `end` node `done`. */
const WITH_END = testWorkflowDescription(DECL, {
  entry: 'work',
  nodes: {
    work: { type: 'context-agent', contextType: 'chat', prompt: 'Work.', result: RESULT_SCHEMA },
    save: { type: 'commit', subject: 'Save' },
    done: { type: 'end', reason: 'finished' },
  },
  edges: [
    { from: 'work', port: 'next', to: 'save' },
    { from: 'save', port: 'next', to: 'done' },
    { from: 'save', port: 'empty', to: 'done' },
  ],
});

/** The agent `work` and its commit `save`; the walk leaves `save` without an edge — the end of the top-level graph. */
const WITHOUT_END = testWorkflowDescription(DECL, {
  entry: 'work',
  nodes: {
    work: { type: 'context-agent', contextType: 'chat', prompt: 'Work.', result: RESULT_SCHEMA },
    save: { type: 'commit', subject: 'Save' },
  },
  edges: [{ from: 'work', port: 'next', to: 'save' }],
});

let dir: string;
let records: string;

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
}

function runFile(): WorkflowRunFile {
  return readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID)!;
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
    remoteRunRecordsDir: () => records,
    workflowSource: testWorkflowSource([DECL], { [DECL.workflow.name]: description }),
  };
}

/** A commit made outside the loop: `file` gets `content`, committed with git directly. */
function outsideCommit(file: string, content: string, subject = 'outside'): void {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
  gitIn('add', file);
  gitIn('commit', '-q', '-m', subject);
}

/**
 * The deps: the agent turn runs `work` and submits `finished`; `afterSave` runs
 * once right after the commit of the commit node `save` — a commit between
 * nodes, before the next node's precondition.
 */
function deps(work: () => void | Promise<void>, afterSave: () => void = () => {}): WorkflowLoopDeps {
  const results = new PendingWorkflowResults();
  let saved = false;
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: { findByRunPath: () => null, create: () => 'wf-thread', markSettled: () => {} },
    git: {
      changedPaths,
      commitPaths: async (root: string, opts: Parameters<typeof projectlessGit.commitPaths>[1]) => {
        const result = await projectlessGit.commitPaths(root, opts);
        if (!saved && result.status === 'committed' && opts.trailers?.['C4s-Step'] === 'save') {
          saved = true;
          afterSave();
        }
        return result;
      },
    },
    runTurn: async (input) => {
      const pin = (input.thread as unknown as { workflowStepPin?: { node: string; path: string } }).workflowStepPin;
      await work();
      const threadId = `sub-${Math.random().toString(36).slice(2)}`;
      if (pin) results.submit(threadId, { node: pin.node, path: pin.path, status: 'finished', result: { status: 'finished' } });
      return { threadId, outcome: { status: 'completed' } };
    },
  };
}

const startNew = (description: Record<string, unknown>, d: WorkflowLoopDeps) =>
  startWorkflowRun(project(description), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, d);

/** The `C4s-Step` trailers of the run's commits, newest first. */
function runSteps(): string[] {
  return gitIn('log', '--format=%(trailers:key=C4s-Step,valueonly,separator=)%x1e')
    .split('\x1e')
    .map((s) => s.trim())
    .filter(Boolean);
}

const agentWrites = () => fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 2;\n');

beforeEach(() => {
  resetLoopLocksForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-precondition-'));
  records = path.join(dir, 'records');
  fs.mkdirSync(path.join(dir, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;\n');
  gitIn('add', 'a.ts');
  gitIn('commit', '-q', '-m', 'initial');
});

afterEach(() => {
  resetLoopLocksForTests();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the precondition before the end (M66 surkms5e)', () => {
  it('[section:surkms5e] a commit between `commit` and the `end` node touching a file the run committed is `waiting: unclear-state` at the end node, with no close commit', async () => {
    const started = await startNew(WITH_END, deps(agentWrites, () => outsideCommit('a.ts', 'export const a = 3;\n')));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    const file = runFile();
    expect(file.done).toBe(false);
    expect(file.waiting).toMatchObject({ at: 'done', reason: 'unclear-state' });
    expect(runSteps()).not.toContain(STEP_CLOSE);
  });

  it('[section:surkms5e] a descendant whose commit leaves the run\'s files untouched passes the precondition of the `end` node and the run closes', async () => {
    const started = await startNew(WITH_END, deps(agentWrites, () => outsideCommit('other.ts', 'export const o = 1;\n')));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(runFile().done).toBe(true);
    expect(runSteps()[0]).toBe(STEP_CLOSE);
  });

  it('[section:surkms5e] the closing step at the end of the top-level graph runs the precondition too; its answer takes HEAD as expected and closes', async () => {
    const started = await startNew(WITHOUT_END, deps(agentWrites, () => outsideCommit('a.ts', 'export const a = 3;\n')));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    const waiting = runFile();
    expect(waiting.done).toBe(false);
    expect(waiting.waiting).toMatchObject({ at: 'save', reason: 'unclear-state' });
    expect(runSteps()).not.toContain(STEP_CLOSE);

    const resumed = await startWorkflowRun(project(WITHOUT_END), { kind: 'resume', id: RUN_ID, answer: 'Yes, HEAD is expected.' }, deps(() => {}));
    await expect(resumed.run).resolves.toEqual({ state: 'done' });
    expect(runFile().done).toBe(true);
    expect(runSteps()[0]).toBe(STEP_CLOSE);
  });

  it('[section:surkms5e] the end of the top-level graph with HEAD unmoved closes the run', async () => {
    const started = await startNew(WITHOUT_END, deps(agentWrites));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(runSteps()[0]).toBe(STEP_CLOSE);
  });
});

describe('HEAD after a context-agent turn (M66 surkms5e)', () => {
  it('[section:surkms5e] a commit of a Remote Run record during the turn is `waiting: unclear-state`: the tolerance of the precondition does not apply within the turn', async () => {
    const started = await startNew(
      WITH_END,
      deps(() => {
        agentWrites();
        outsideCommit('records/r1.json', '{}\n', 'Remote Run record');
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    const file = runFile();
    expect(file.waiting).toMatchObject({ at: 'work', reason: 'unclear-state' });
    expect(file.waiting!.question).toContain('HEAD moved');
    expect(runSteps()).not.toContain('save');
  });
});

describe('the loop lock and the repository lock (M66 g7e2ozoz, brh9rhj1; M28 ezudoqef, 296d0839)', () => {
  it('[section:g7e2ozoz] the loop lock is held for the whole run while the M28 repository lock is taken per commit only — free during an agent turn', async () => {
    const seen: { holder: string | null; repoLockFree: boolean | null } = { holder: null, repoLockFree: null };
    const service = new GitService(dir, []);
    const started = await startNew(
      WITH_END,
      deps(async () => {
        seen.holder = loopLockHolder(dir);
        seen.repoLockFree = (await service.tryWithRepoLock(async () => true)) === true;
        agentWrites();
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(seen.holder).toBe(RUN_ID);
    expect(seen.repoLockFree).toBe(true);
    // Released on the run's exit.
    expect(loopLockHolder(dir)).toBeNull();
  });

  it('[section:brh9rhj1] a second start in the same repository while the loop lock is held is refused `WORKFLOW_RUNNING`', async () => {
    let second: unknown = null;
    const started = await startNew(
      WITH_END,
      deps(async () => {
        agentWrites();
        second = await startWorkflowRun(
          project(WITH_END),
          { kind: 'new', workflowProject: DECL.workflow.name, input: { ...INPUT, path: 'b.md' } },
          deps(() => {}),
        ).catch((err: unknown) => err);
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(second).toMatchObject({ code: 'WORKFLOW_RUNNING' });
  });
});
