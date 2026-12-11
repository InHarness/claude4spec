/**
 * 2.1.114 — M66 (Workflow Runs), `wkck84tf` and `stke4n4t`: the stop of a run
 * (`stop_workflow`) and the loop's checkpoint. The stop sets the stop marker
 * of the loop's run in process and aborts the turn of the run's sub-thread in
 * progress; before every step and around every turn the loop checks the marker
 * and whether its workflow thread exists, and leaves — with no nudge, no new
 * sub-thread and no `waiting` written — so the run reads `interrupted`.
 *
 * The loop runs for real over a temporary git repository and an in-memory
 * thread store; the role turn is a stub.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from '../services/chat.js';
import { createWorkflowThread, type OpenThreadAndRunTurnInput } from '../services/server-turn.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { startWorkflowRun, WorkflowLoopMemory, workflowRunReportOf, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { readWorkflowRunFile } from './run-file.js';
import { loopLockHolder, requestLoopRunStop, resetLoopLocksForTests, workflowRunState } from './run-state.js';
import type { WorkflowStartProject } from './start.js';
import { testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const INPUT = { kind: 'plans', projectId: 'p', path: 'r1.md' };

const role = (name: string, kind: WorkflowRole['kind']): WorkflowRole => ({
  name,
  kind,
  contextType: 'chat',
  pinnedArtifact: null,
  instructions: { kind: 'template', snippet: `${name}-template`, template: `Do the ${name} work.` },
  roleTools: [],
  resultSchema: { snippet: `${name}-result`, validate: () => [] },
  verdicts: kind === 'step-assessing' || kind === 'whole-assessing' ? { approve: 'next', changes: 'round' } : null,
});

const DECL: WorkflowDeclaration = {
  workflow: { name: 'demo-flow', input: { kind: 'plan', project: 'spec' }, commitRepository: 'spec', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('planner', 'planning'), role('executor', 'writing'), role('reviewer', 'whole-assessing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: { role: 'reviewer' }, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

let dir: string;
let db: Database.Database;
let chat: ChatService;
let turns: OpenThreadAndRunTurnInput[];
let aborted: string[];
let memory: WorkflowLoopMemory;

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
}

function project(): WorkflowStartProject {
  const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const roots = {
    byKind: (kind: string) => (kind === 'workflow-runs' ? [runsRoot] : []),
    list: () => [runsRoot],
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: 'p',
    projectDir: dir,
    roots,
    capabilities: { has: () => true },
    repoRootFor: () => dir,
    readSetting: () => undefined,
    workflowSource: testWorkflowSource([DECL]),
  };
}

/** The deps of the loop; `runTurn` is the role turn of the case. */
function deps(runTurn: WorkflowLoopDeps['runTurn']): WorkflowLoopDeps {
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    git: {
      changedPaths: async () => ({ status: 'clean' }),
      commitPaths: async () => {
        throw new Error('no commit is expected in these cases');
      },
    } as unknown as WorkflowLoopDeps['git'],
    results: new PendingWorkflowResults(),
    memory,
    workflowThreads: {
      findByRunPath: (runPath) => chat.findWorkflowThreadByRunPath(runPath),
      create: (input) => createWorkflowThread(chat, input),
      markSettled: () => {},
      exists: (threadId) => chat.getThreadMeta(threadId) !== null,
    },
    abortSubThreadTurns: (workflowThreadId) => aborted.push(workflowThreadId),
    runTurn,
  };
}

function runFile() {
  return readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID)!;
}

beforeEach(() => {
  resetLoopLocksForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-stop-'));
  fs.mkdirSync(path.join(dir, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
  gitIn('add', 'README.md');
  gitIn('-c', 'user.email=t@example.com', '-c', 'user.name=Test', 'commit', '-q', '-m', 'initial');
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  chat = new ChatService(db);
  turns = [];
  aborted = [];
  memory = new WorkflowLoopMemory();
});

afterEach(() => {
  resetLoopLocksForTests();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('stop_workflow (M66 wkck84tf)', () => {
  it('[ac:ac-zatrzymanie-przebiegu-przerywa-trwaja] [ac:ac-po-zatrzymaniu-przebiegu-petla-nie-za] a stop during a role turn aborts the turn of the sub-thread, and the loop starts no new turn: no nudge, no new sub-thread', async () => {
    let workflowThreadId = '';
    const started = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: 'demo-flow', input: INPUT },
      deps(async (input) => {
        turns.push(input);
        // The person stops the run while the role's turn is in progress.
        expect(requestLoopRunStop(dir, RUN_ID)).toBe(true);
        // The turn aborted by the stop ends with no result.
        return { threadId: `sub-${turns.length}`, outcome: { status: 'error', code: 'ABORTED', message: 'Aborted' } };
      }),
    );
    workflowThreadId = started.threadId;
    const end = await started.run;
    expect(end).toMatchObject({ state: 'interrupted', stopped: 'stop' });
    // The turn of the run's sub-thread was aborted — through the run's workflow thread.
    expect(aborted).toEqual([workflowThreadId]);
    // One turn only: the aborted attempt is neither nudged nor repeated in a fresh sub-thread.
    expect(turns).toHaveLength(1);
  });

  it('[ac:ac-zatrzymany-przebieg-ma-stan-interrupt] after the stop the run reads `interrupted`, with no `waiting` written and the lock released; its report is not `failed`', async () => {
    const started = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: 'demo-flow', input: INPUT },
      deps(async (input) => {
        turns.push(input);
        requestLoopRunStop(dir, RUN_ID);
        return { threadId: 'sub-1', outcome: { status: 'completed' } };
      }),
    );
    await started.run;
    const file = runFile();
    expect(file.waiting).toBeNull();
    expect(file.done).toBe(false);
    expect(loopLockHolder(dir)).toBeNull();
    expect(workflowRunState(file, dir)).toBe('interrupted');
    const report = await started.report;
    expect(report.outcome).toBe('partial');
    expect(report.summary).toContain('was interrupted');
    // The read of the run afterwards does not take the stop for an error either.
    expect((await workflowRunReportOf(null, file, 'interrupted', dir, memory)).outcome).toBe('partial');
  });

  it('a stop before the first step: the loop leaves at its first checkpoint and orders no turn', async () => {
    const started = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: 'demo-flow', input: INPUT },
      deps(async (input) => {
        turns.push(input);
        return { threadId: 'sub-1', outcome: { status: 'completed' } };
      }),
    );
    // The start answered before the loop's first step; the stop lands in between.
    expect(requestLoopRunStop(dir, RUN_ID)).toBe(true);
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted', stopped: 'stop' });
    expect(turns).toEqual([]);
  });

  it('a run without a loop in process is left as it is, also on a repeated stop; the marker does not outlive the loop', async () => {
    const started = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: 'demo-flow', input: INPUT },
      deps(async () => {
        requestLoopRunStop(dir, RUN_ID);
        return { threadId: 'sub-1', outcome: { status: 'completed' } };
      }),
    );
    await started.run;
    const before = JSON.stringify(runFile());
    expect(requestLoopRunStop(dir, RUN_ID)).toBe(false);
    expect(requestLoopRunStop(dir, RUN_ID)).toBe(false);
    expect(JSON.stringify(runFile())).toBe(before);
    // A resume starts with no stop marker: it orders the role's turn again.
    turns = [];
    const resumed = await startWorkflowRun(
      project(),
      { kind: 'resume', id: RUN_ID },
      deps(async (input) => {
        turns.push(input);
        requestLoopRunStop(dir, RUN_ID);
        return { threadId: 'sub-2', outcome: { status: 'completed' } };
      }),
    );
    expect(resumed.threadId).toBe(started.threadId);
    await resumed.run;
    expect(turns).toHaveLength(1);
  });
});

describe('the checkpoint on the workflow thread (M66 wkck84tf)', () => {
  it('[ac:ac-usuniecie-watku-workflow-biegnacego-p] [ac:ac-po-usunieciu-watku-workflow-biegnaceg] the workflow thread deleted during a turn ends the loop at the next checkpoint: no nudge, and the run reads `interrupted`', async () => {
    const started = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: 'demo-flow', input: INPUT },
      deps(async (input) => {
        turns.push(input);
        // The person deletes the run's workflow thread while the role works.
        expect(input.thread).toMatchObject({ parentThreadId: expect.any(String) });
        db.prepare(`DELETE FROM chat_thread WHERE thread_kind = 'workflow'`).run();
        // The turn ended without a result: without the checkpoint it would be nudged.
        return { threadId: 'sub-1', outcome: { status: 'completed' } };
      }),
    );
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted', stopped: 'thread-gone' });
    expect(turns).toHaveLength(1);
    const file = runFile();
    expect(file.waiting).toBeNull();
    expect(workflowRunState(file, dir)).toBe('interrupted');
  });

  it('a turn that fails because its thread went with the workflow thread is the checkpoint\'s exit, not the run\'s error', async () => {
    const started = await startWorkflowRun(
      project(),
      { kind: 'new', workflowProject: 'demo-flow', input: INPUT },
      deps(async (input) => {
        turns.push(input);
        db.prepare(`DELETE FROM chat_thread WHERE thread_kind = 'workflow'`).run();
        throw new Error('thread not found');
      }),
    );
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted', stopped: 'thread-gone' });
    expect((await started.report).outcome).toBe('partial');
  });
});
