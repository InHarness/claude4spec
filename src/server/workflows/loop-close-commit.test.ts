/**
 * 2.1.121 — M66 (Workflow Runs), `g7e2ozoz`: the close commit carries the
 * files the closing actions changed, also in a run without a whole
 * assessment — the loop takes the tree snapshot before the closing actions
 * when there is none, and the close commit counts the files changed against
 * it (like `mark-plan-applied` of `plan-execution` with `review: false`,
 * which writes `applied: true` into the input plan's header).
 *
 * The loop runs for real over a temporary code repository with real git and
 * an in-memory thread store; the role turn is a stub that changes a file and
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
import { STEP_PLAN, TRAILER_DONE, TRAILER_STEP, TRAILER_WORKFLOW_RUN } from '../../shared/workflow-runs.js';
import type { WorkflowCloseAction, WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { stepResultsReport } from './report.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { newWorkflowRunFile, readWorkflowRunFile, writeWorkflowRunFile } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const INPUT = { kind: 'brief', projectId: 'app-spec', path: 'b.md' };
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
let turns: number;

/** A closing action like `mark-plan-applied`: it writes `applied: true` into the plan's header. */
const markApplied: WorkflowCloseAction = {
  name: 'mark-plan-applied',
  mode: 'once',
  when: () => true,
  run: async () => {
    fs.writeFileSync(path.join(codeRepo, PLAN), '---\napplied: true\n---\n# Plan\n');
    return { ok: true };
  },
};

const DECL: WorkflowDeclaration = {
  workflow: { name: 'code-flow', input: { kind: 'brief', project: 'spec' }, commitRepository: 'code', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('planner', 'planning'), role('builder', 'writing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  // No whole assessment: the snapshot before the closing actions is the loop's own.
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, subject: () => 'step s1', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => true, actions: [markApplied] },
  report: stepResultsReport,
  settingsFields: [],
};

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: codeRepo, encoding: 'utf8' });
}

function runsRootAbs() {
  return { rootId: 'workflow-runs', dir: path.join(codeRepo, RUNS_DIR) };
}

function project(): WorkflowStartProject {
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
    },
    runTurn: async () => {
      turns++;
      fs.writeFileSync(path.join(codeRepo, 'src.ts'), `export const turn = ${turns};\n`);
      const threadId = `sub-${turns}`;
      results.submit(threadId, { role: 'builder', result: { status: 'finished' }, status: 'finished' });
      return { threadId, outcome: { status: 'completed' } };
    },
  };
}

/** A planned run, its plan committed: one step `s1`, `pending`. */
function plannedRun(): void {
  const file = newWorkflowRunFile({
    id: RUN_ID,
    workflow: DECL.workflow.name,
    input: INPUT,
    createdBy: 'user',
    baseSha: gitIn('rev-parse', 'HEAD').trim(),
    settings: { 'demo.maxRounds': 3 },
  });
  file.steps = [{ id: 's1', fields: {}, status: 'pending', round: 0, baseSha: null, result: null, findings: [] }];
  writeWorkflowRunFile(runsRootAbs(), file);
  gitIn('add', RUNS_DIR);
  gitIn('commit', '-q', '-m', `Plan of workflow run ${RUN_ID}`, '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: ${STEP_PLAN}`);
}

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
  turns = 0;
});

afterEach(() => {
  resetLoopLocksForTests();
  chatDb.close();
  fs.rmSync(codeRepo, { recursive: true, force: true });
});

describe('the close commit of a run without a whole assessment (M66 g7e2ozoz)', () => {
  it('carries the file a closing action changed, together with the run file with `done: true`', async () => {
    plannedRun();
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await expect(started.run).resolves.toMatchObject({ state: 'done' });
    expect(turns).toBe(1);

    const sha = gitIn('log', '--format=%H', `--grep=${TRAILER_DONE}: true`).trim().split('\n')[0]!;
    expect(sha).not.toBe('');
    const files = gitIn('show', '--name-only', '--format=', sha).trim().split('\n').filter(Boolean);
    expect(files).toContain(PLAN);
    expect(files.some((f) => f.startsWith(`${RUNS_DIR}/`))).toBe(true);
    // The step's file went with the step's commit, not with the close commit.
    expect(files).not.toContain('src.ts');

    // Nothing of the plan is left uncommitted; the run file carries no snapshot.
    expect(gitIn('status', '--porcelain', '--', PLAN).trim()).toBe('');
    expect(gitIn('show', `${sha}:${PLAN}`)).toContain('applied: true');
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.done).toBe(true);
    expect(file.treeSnapshot ?? null).toBeNull();
  });
});
