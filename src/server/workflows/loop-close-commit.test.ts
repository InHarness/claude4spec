/**
 * 2.1.129 — M66 (Workflow Runs), `st109le9`, `g7e2ozoz`: the closing of a run.
 * There are no closing actions any more: an operation that closes the work —
 * like `mark-plan-applied`, which writes `applied: true` into the input plan's
 * header — is the work of a context agent followed by a `commit` node, and the
 * close commit carries the run file alone. An uncommitted change of the tree
 * when the run reaches its end is `waiting: unclear-state`; its answer takes
 * the tree as expected and closes the run.
 *
 * The loop runs for real over a temporary code repository with real git and
 * an in-memory thread store; the agent turn is a stub that changes a file and
 * submits `finished`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from '../services/chat.js';
import { createWorkflowThread } from '../services/server-turn.js';
import { TRAILER_DONE } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { readWorkflowRunFile } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';
import { testWorkflowDescription, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const INPUT = { kind: 'briefs', projectId: 'app-spec', path: `${RUN_ID}.md` };
const PLAN = 'plans/p.md';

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

let codeRepo: string;
let chatDb: Database.Database;
let chat: ChatService;
let results: PendingWorkflowResults;
let turns: string[];

const DECL: WorkflowDeclaration = {
  workflow: { name: 'code-flow', input: { kind: 'brief', project: 'spec' }, commitRepository: 'code', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('builder', 'writing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, subject: () => 'step s1', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => true, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

const agent = (prompt: string) => ({ type: 'context-agent', contextType: 'chat', prompt, result: { type: 'object', properties: {} } });

/** The builder and its commit, then the agent that marks the plan applied (like `mark-plan-applied`) and its commit. */
const MARKING = testWorkflowDescription(DECL, {
  entry: 'builder',
  nodes: {
    builder: agent('Build.'),
    save: { type: 'commit', subject: 'step s1' },
    markApplied: agent('Write `applied: true` into the header of {{input.artifact}}.'),
    appliedCommit: { type: 'commit', subject: 'Plan applied' },
    done: { type: 'end' },
  },
  edges: [
    { from: 'builder', port: 'next', to: 'save' },
    { from: 'save', port: 'next', to: 'markApplied' },
    { from: 'markApplied', port: 'next', to: 'appliedCommit' },
    { from: 'appliedCommit', port: 'next', to: 'done' },
  ],
});

/** The builder and its commit, then a question to the person before the end. */
const CONFIRMING = testWorkflowDescription(DECL, {
  entry: 'builder',
  nodes: {
    builder: agent('Build.'),
    save: { type: 'commit', subject: 'step s1' },
    confirm: { type: 'wait', reason: 'confirm', question: 'Close the run?' },
    done: { type: 'end', reason: 'confirmed' },
  },
  edges: [
    { from: 'builder', port: 'next', to: 'save' },
    { from: 'save', port: 'next', to: 'confirm' },
    { from: 'confirm', port: 'answer', to: 'done' },
  ],
});

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: codeRepo, encoding: 'utf8' });
}

function runsRootAbs() {
  return { rootId: 'workflow-runs', dir: path.join(codeRepo, RUNS_DIR) };
}

function project(description: Record<string, unknown>): WorkflowStartProject {
  const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const roots = {
    byKind: (kind: string) => (kind === 'workflow-runs' ? [runsRoot] : []),
    list: () => [runsRoot],
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: 'codebase-app',
    projectDir: codeRepo,
    roots,
    capabilities: { has: () => true },
    repoRootFor: (repository) => (repository === 'code' ? codeRepo : null),
    readSetting: () => undefined,
    workflowSource: testWorkflowSource([DECL], { [DECL.workflow.name]: description }),
  };
}

function deps(): WorkflowLoopDeps {
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: {
      findByRunPath: (runPath) => chat.findWorkflowThreadByRunPath(runPath),
      create: (input) => createWorkflowThread(chat, input),
      markSettled: () => {},
    },
    runTurn: async (input) => {
      const pin = 'workflowStepPin' in input.thread ? input.thread.workflowStepPin : null;
      if (!pin) throw new Error('every turn opens a pinned sub-thread here');
      turns.push(pin.node);
      if (pin.node === 'markApplied') fs.writeFileSync(path.join(codeRepo, PLAN), '---\napplied: true\n---\n# Plan\n');
      else fs.writeFileSync(path.join(codeRepo, 'src.ts'), `export const turn = ${turns.length};\n`);
      const threadId = `sub-${turns.length}`;
      results.submit(threadId, { node: pin.node, path: pin.path, status: 'finished', result: { status: 'finished' } });
      return { threadId, outcome: { status: 'completed' } };
    },
  };
}

const startNew = (description: Record<string, unknown>) =>
  startWorkflowRun(project(description), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps());
const closeCommit = () => gitIn('log', '--format=%H', `--grep=${TRAILER_DONE}: true`).trim().split('\n')[0]!;
const filesOf = (sha: string) => gitIn('show', '--name-only', '--format=', sha).trim().split('\n').filter(Boolean);

beforeEach(() => {
  resetLoopLocksForTests();
  codeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-close-'));
  fs.mkdirSync(path.join(codeRepo, RUNS_DIR), { recursive: true });
  fs.mkdirSync(path.join(codeRepo, 'plans'), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(codeRepo, 'README.md'), '# code\n');
  fs.writeFileSync(path.join(codeRepo, PLAN), '---\napplied: false\n---\n# Plan\n');
  gitIn('add', 'README.md', PLAN);
  gitIn('commit', '-q', '-m', 'initial');
  chatDb = new Database(':memory:');
  chatDb.pragma('foreign_keys = ON');
  runMigrations(chatDb);
  chat = new ChatService(chatDb);
  results = new PendingWorkflowResults();
  turns = [];
});

afterEach(() => {
  resetLoopLocksForTests();
  chatDb.close();
  fs.rmSync(codeRepo, { recursive: true, force: true });
});

describe('the close commit (M66 st109le9, g7e2ozoz)', () => {
  it('carries the run file alone; the change of the agent that closes the work went in with its own commit', async () => {
    const started = await startNew(MARKING);
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(turns).toEqual(['builder', 'markApplied']);

    const subjects = gitIn('log', '--format=%s').trim().split('\n');
    expect(subjects.slice(0, 3)).toEqual([`Close of workflow run ${RUN_ID}`, 'Plan applied', 'step s1']);
    const sha = closeCommit();
    expect(filesOf(sha)).toEqual([`${RUNS_DIR}/${RUN_ID}.json`]);
    // The plan's header went with the commit node after the agent that wrote it.
    const applied = gitIn('log', '--format=%H', '--grep=^Plan applied$').trim();
    expect(filesOf(applied)).toContain(PLAN);
    expect(filesOf(applied)).not.toContain('src.ts');
    expect(gitIn('show', `${applied}:${PLAN}`)).toContain('applied: true');

    // Nothing of the plan is left uncommitted; the run file carries no snapshot.
    expect(gitIn('status', '--porcelain', '--', PLAN).trim()).toBe('');
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.done).toBe(true);
    expect(file.cursor).toBeNull();
    expect(file.treeSnapshot ?? null).toBeNull();
  });

  it('an uncommitted change when the run reaches its end is `waiting: unclear-state`; its answer closes the run without committing the change', async () => {
    const first = await startNew(CONFIRMING);
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'confirm' });
    // While the run waits, a file changes outside it.
    fs.writeFileSync(path.join(codeRepo, 'stray.ts'), 'export {};\n');

    const second = await startWorkflowRun(project(CONFIRMING), { kind: 'resume', id: RUN_ID, answer: 'yes' }, deps());
    await expect(second.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    const waiting = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(waiting.done).toBe(false);
    expect(waiting.waiting).toMatchObject({ at: 'done', reason: 'unclear-state' });
    expect(waiting.waiting!.question).toContain('stray.ts');

    const third = await startWorkflowRun(project(CONFIRMING), { kind: 'resume', id: RUN_ID, answer: 'take it as expected' }, deps());
    await expect(third.run).resolves.toEqual({ state: 'done' });
    expect(turns).toEqual(['builder']);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.done).toBe(true);
    expect(file.endReason).toBe('confirmed');
    expect(filesOf(closeCommit())).toEqual([`${RUNS_DIR}/${RUN_ID}.json`]);
    expect(gitIn('status', '--porcelain', '--', 'stray.ts').trim()).toBe('?? stray.ts');
  });
});
