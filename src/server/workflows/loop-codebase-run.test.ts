/**
 * 2.1.115 — M66 (Workflow Runs), `vhzwphy5`, `6eai970x`: a run of a workflow
 * whose commit repository is `kod` belongs to the Codebase project it starts
 * in — its workflow thread and role sub-threads live in that project's
 * database, never in the one of the input's project (a spec project here) —
 * and its report, at every exit (a refused start, `waiting`, `interrupted`,
 * `done`), has the shape of the runner's handoff plus its `outcome`.
 *
 * The loop runs for real over a temporary code repository and two in-memory
 * thread stores (the Codebase project's and the spec project's); the role
 * turn is a stub.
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
import { TRAILER_WORKFLOW_RUN } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import {
  refusedWorkflowStartReport,
  startWorkflowRun,
  workflowRunReportOf,
  WorkflowLoopMemory,
  type WorkflowLoopDeps,
} from './loop.js';
import { workflowRunReport, type WorkflowReportDescription } from './report.js';
import { PendingWorkflowResults } from './role-results.js';
import { newWorkflowRunFile, readWorkflowRunFile } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import { WorkflowStartRefusalError, type WorkflowStartProject } from './start.js';
import { testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const RUN_PATH = `${RUN_ID}.json`;
const CODEBASE_ID = 'codebase-app';
const SPEC_ID = 'app-spec';
/** The input comes from the spec project: the run file keeps that project's id. */
const INPUT = { kind: 'briefs', projectId: SPEC_ID, path: `${RUN_ID}.md` };
const QUESTION = 'Which module goes first?';
const HANDOFF_KEYS = ['commits', 'conflicts', 'decisions', 'outcome', 'summary'];
/** A report from the loop's exit carries `runState` too (M66 `6eai970x`). */
const EXIT_KEYS = [...HANDOFF_KEYS, 'runState'].sort();
/** The description's `outputs`: the report's `decisions` and `conflicts`. */
const REPORT_DESC: WorkflowReportDescription = {
  inputs: { brief: { type: 'artifact', kind: 'brief' } },
  nodes: {
    builder: { type: 'context-agent', contextType: 'chat', prompt: '…', result: {} },
    auditor: { type: 'context-agent', contextType: 'chat', prompt: '…', result: {} },
  },
  outputs: { decisions: 'all.nodes.builder.deviations', conflicts: 'all.nodes.auditor.findings' },
};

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
  workflow: { name: 'code-flow', input: { kind: 'brief', project: 'spec' }, commitRepository: 'code', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('planner', 'planning'), role('builder', 'writing'), role('reviewer', 'whole-assessing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: { role: 'reviewer' }, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

/** The Codebase project's directory: its code repository. */
let codeRepo: string;
let codebaseDb: Database.Database;
let specDb: Database.Database;
let codebaseChat: ChatService;
let specChat: ChatService;
let turns: OpenThreadAndRunTurnInput[];

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: codeRepo, encoding: 'utf8' });
}

/** The Codebase project: `kod` is its code repository; it has no spec repository. */
function codebaseProject(over: Partial<WorkflowStartProject> = {}): WorkflowStartProject {
  const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const roots = {
    byKind: (kind: string) => (kind === 'workflow-runs' ? [runsRoot] : []),
    list: () => [runsRoot],
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: CODEBASE_ID,
    projectDir: codeRepo,
    roots,
    capabilities: { has: () => true },
    repoRootFor: (repository) => (repository === 'code' ? codeRepo : null),
    readSetting: () => undefined,
    workflowSource: testWorkflowSource([DECL]),
    ...over,
  };
}

function db(): Database.Database {
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  runMigrations(d);
  return d;
}

/** The deps the Codebase project's router gives the engine: its own thread store and turn. */
function deps(runTurn?: WorkflowLoopDeps['runTurn']): WorkflowLoopDeps {
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    results: new PendingWorkflowResults(),
    memory: new WorkflowLoopMemory(),
    workflowThreads: {
      findByRunPath: (runPath) => codebaseChat.findWorkflowThreadByRunPath(runPath),
      create: (input) => createWorkflowThread(codebaseChat, input),
      markSettled: () => {},
    },
    runTurn:
      runTurn ??
      (async (input) => {
        turns.push(input);
        throw new Error('stub turn: the run stops here');
      }),
  };
}

/** A role turn that asks a question: the run stops `waiting: role-question`. */
const askingTurn: WorkflowLoopDeps['runTurn'] = async (input) => {
  turns.push(input);
  return { threadId: 'sub-asking', outcome: { status: 'error', code: 'ABORTED', message: 'Aborted' }, question: QUESTION };
};

function workflowThreadIds(d: Database.Database): string[] {
  return (d.prepare(`SELECT id FROM chat_thread WHERE thread_kind = 'workflow'`).all() as Array<{ id: string }>).map((r) => r.id);
}

function runsRootAbs() {
  return { rootId: 'workflow-runs', dir: path.join(codeRepo, RUNS_DIR) };
}

beforeEach(() => {
  resetLoopLocksForTests();
  codeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-codebase-'));
  fs.mkdirSync(path.join(codeRepo, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(codeRepo, 'README.md'), '# code\n');
  gitIn('add', 'README.md');
  gitIn('-c', 'user.email=t@example.com', '-c', 'user.name=Test', 'commit', '-q', '-m', 'initial');
  codebaseDb = db();
  specDb = db();
  codebaseChat = new ChatService(codebaseDb);
  specChat = new ChatService(specDb);
  turns = [];
});

afterEach(() => {
  resetLoopLocksForTests();
  codebaseDb.close();
  specDb.close();
  fs.rmSync(codeRepo, { recursive: true, force: true });
});

describe('a run with the commit repository `kod` lives in the Codebase project it starts in (M66 vhzwphy5)', () => {
  it('[ac:ac-watek-workflow-przebiegu-z-repozytori] its workflow thread is founded in the Codebase project\'s database, never in the input project\'s', async () => {
    const started = await startWorkflowRun(codebaseProject(), { kind: 'new', workflowProject: 'code-flow', input: INPUT }, deps());
    await started.run;
    expect(workflowThreadIds(codebaseDb)).toEqual([started.threadId]);
    expect(codebaseChat.getWorkflowRunPin(started.threadId)).toEqual({ runPath: RUN_PATH, workflow: 'code-flow', input: INPUT });
    expect(workflowThreadIds(specDb)).toEqual([]);
    expect(specChat.findWorkflowThreadByRunPath(RUN_PATH)).toBeNull();
    // The run file lies in the Codebase project's runs root and keeps the input's project.
    expect(readWorkflowRunFile(runsRootAbs(), RUN_ID)?.input).toEqual(INPUT);
  });

  it('[ac:ac-podwatki-rol-przebiegu-z-repozytorium] its role sub-threads are founded under that workflow thread, by the Codebase project\'s turn', async () => {
    const started = await startWorkflowRun(codebaseProject(), { kind: 'new', workflowProject: 'code-flow', input: INPUT }, deps());
    await started.run;
    expect(turns).toHaveLength(1);
    expect(turns[0]!.thread).toMatchObject({
      parentThreadId: started.threadId,
      workflowStepPin: { runPath: RUN_PATH, node: 'work', path: 'work' },
    });
    // The parent is a thread of the Codebase project's database.
    expect(codebaseChat.getThreadKind(started.threadId)).toBe('workflow');
  });
});

describe('the report of a run in the shape of the runner\'s handoff (M66 6eai970x)', () => {
  it('[ac:ac-odmowa-startu-przebiegu-daje-raport-z] a refused start gives a report with `outcome: failed` and the refusal', async () => {
    // A project without the code repository does not have a `kod` workflow.
    const project = codebaseProject({ repoRootFor: () => null });
    const err = await startWorkflowRun(project, { kind: 'new', workflowProject: 'code-flow', input: INPUT }, deps()).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(WorkflowStartRefusalError);
    const report = refusedWorkflowStartReport(err);
    expect(Object.keys(report).sort()).toEqual(HANDOFF_KEYS);
    expect(report).toMatchObject({ outcome: 'failed', commits: [], decisions: [], conflicts: [] });
    expect(report.summary).toContain('WORKFLOW_NOT_FOUND');
    // Nothing was founded or written.
    expect(workflowThreadIds(codebaseDb)).toEqual([]);
    expect(readWorkflowRunFile(runsRootAbs(), RUN_ID)).toBeNull();
  });

  it('[ac:ac-przebieg-w-stanie-waiting-daje-raport] a run in `waiting` gives a report with `outcome: partial` and the question in `summary`', async () => {
    const started = await startWorkflowRun(codebaseProject(), { kind: 'new', workflowProject: 'code-flow', input: INPUT }, deps(askingTurn));
    await expect(started.run).resolves.toMatchObject({ state: 'waiting', reason: 'role-question' });
    const report = await started.report;
    expect(Object.keys(report).sort()).toEqual(EXIT_KEYS);
    expect(report.outcome).toBe('partial');
    expect(report.summary).toContain(QUESTION);
    // The same report as the read of the run answers it.
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    await expect(workflowRunReportOf(REPORT_DESC, file, 'waiting', codeRepo, new WorkflowLoopMemory())).resolves.toMatchObject({ outcome: 'partial', runState: 'waiting' });
  });

  it('[ac:ac-przebieg-w-stanie-interrupted-daje-ra] a run in `interrupted` gives a report with `outcome: partial`, its commits read from the code repository', async () => {
    const started = await startWorkflowRun(codebaseProject(), { kind: 'new', workflowProject: 'code-flow', input: INPUT }, deps(askingTurn));
    await started.run;
    // The `waiting` of the question is a run commit already (M66 `g7e2ozoz`).
    const waitingSha = gitIn('rev-parse', 'HEAD').trim();
    // A commit of the run in the code repository, found by its trailer.
    fs.writeFileSync(path.join(codeRepo, 'src.ts'), 'export {};\n');
    gitIn('add', 'src.ts');
    gitIn('-c', 'user.email=t@example.com', '-c', 'user.name=Test', 'commit', '-q', '-m', 'step', '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}`);
    const sha = gitIn('rev-parse', 'HEAD').trim();
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    file.waiting = null;
    // No error of a loop in this process: the interrupted run is `partial`, not `failed`.
    const report = await workflowRunReportOf(REPORT_DESC, file, 'interrupted', codeRepo, new WorkflowLoopMemory());
    expect(Object.keys(report).sort()).toEqual(EXIT_KEYS);
    // Every commit of the run since its base, oldest first.
    expect(report).toMatchObject({ outcome: 'partial', commits: [waitingSha, sha] });
    expect(report.summary).toContain('interrupted');
  });

  it('[ac:ac-raport-przebiegu-z-done-true-i-niepus] a run with `done: true` and non-empty `conflicts` has `outcome: partial`', () => {
    const file = newWorkflowRunFile({ id: RUN_ID, workflowProject: 'code-flow', input: INPUT, createdBy: 'user', baseSha: 'a'.repeat(40), settings: {} });
    file.done = true;
    file.nodes.builder = { status: 'done', result: { deviations: ['d'] } };
    file.nodes.auditor = { status: 'done', result: { verdict: 'incomplete', findings: ['c'] } };
    const report = workflowRunReport(REPORT_DESC, file, { state: 'done' }, ['c1']);
    expect(Object.keys(report).sort()).toEqual(EXIT_KEYS);
    expect(report).toMatchObject({ outcome: 'partial', decisions: ['d'], conflicts: ['c'], commits: ['c1'] });
  });
});
