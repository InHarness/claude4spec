/**
 * 2.1.122 — M65 (Brief Implementation) `zz8f1kjj`, `q3lmevyu`: the step run of
 * `brief-implementation` as the engine executes it —
 *  - with the setting `review: false` (2.1.129: the template's, chosen at start) the unit goes on after the verifier's `covered`, and no
 *    sub-thread of the node `reviewer` is made; with `true` the reviewer runs after the verifier;
 *  - a unit that changed nothing (`unitCommit`/`empty` → `unitGateOn`) goes on to the next unit
 *    without a commit and without `waiting`.
 *
 * The loop runs for real over a temporary code repository with real git and an in-memory thread
 * store. The step run (`stepAssessments` with the reviewer's switch, `maxRoundsKey`,
 * `emptyStepPassesOn`) and the roles' verdicts are brief-implementation's own; the role turns are
 * stubs, and the whole assessment is left out so the run closes right after its units.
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
import { STEP_PLAN, TRAILER_STEP, TRAILER_WORKFLOW_RUN } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from '../workflows/declaration.js';
import { stepResultsReport } from '../workflows/report.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from '../workflows/loop.js';
import { PendingWorkflowResults } from '../workflows/role-results.js';
import { newWorkflowRunFile, readWorkflowRunFile, writeWorkflowRunFile } from '../workflows/run-file.js';
import { resetLoopLocksForTests } from '../workflows/run-state.js';
import type { WorkflowStartProject } from '../workflows/start.js';
import { BRIEF_IMPLEMENTATION_WORKFLOW, IMPLEMENTATION_REVIEW_KEY } from './workflow.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const INPUT = { kind: 'brief', projectId: 'codebase-app', path: 'b.md' };
const REAL = BRIEF_IMPLEMENTATION_WORKFLOW;

/** A real role of brief-implementation with a stub first message and a result taken as it is. */
function stubRole(name: string): WorkflowRole {
  const real = REAL.roles.find((r) => r.name === name);
  if (!real) throw new Error(`brief-implementation has no role ${name}`);
  return {
    ...real,
    contextType: 'chat',
    instructions: { kind: 'template', snippet: `${name}-template`, template: `Do the ${name} work.` },
    resultSchema: { snippet: `${name}-result`, validate: () => [] },
  };
}

const DECL: WorkflowDeclaration = {
  workflow: { name: 'brief-flow', input: { kind: 'brief', project: 'current' }, commitRepository: 'code', runId: () => RUN_ID },
  startRefusals: [],
  roles: ['planner', 'builder', 'verifier', 'reviewer'].map(stubRole),
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: {
    checksKey: null,
    stepAssessments: REAL.stepRun.stepAssessments,
    wholeAssessment: null,
    maxRoundsKey: REAL.stepRun.maxRoundsKey,
    gatesKey: null,
    ...(REAL.stepRun.emptyStepPassesOn !== undefined ? { emptyStepPassesOn: REAL.stepRun.emptyStepPassesOn } : {}),
  },
  commitScope: { paths: { kind: 'whole-tree' }, subject: (_file, stepId) => `step ${stepId}`, beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => true, actions: [] },
  report: stepResultsReport,
  settingsFields: [],
};

let codeRepo: string;
let chatDb: Database.Database;
let chat: ChatService;
let results: PendingWorkflowResults;
/** `<role>@<step>` of every sub-thread a turn ran in, in order. */
let turns: string[];
/** Units whose builder changes nothing. */
let emptyUnits: Set<string>;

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
    runTurn: async (input) => {
      const pin = (input.thread as { workflowStepPin?: { role: string; stepId?: string } }).workflowStepPin;
      const name = pin?.role ?? 'nudge';
      const stepId = pin?.stepId ?? '-';
      turns.push(`${name}@${stepId}`);
      const threadId = `sub-${turns.length}`;
      if (name === 'builder') {
        if (!emptyUnits.has(stepId)) fs.writeFileSync(path.join(codeRepo, `${stepId}.ts`), `export const turn = ${turns.length};\n`);
        results.submit(threadId, { role: 'builder', result: { status: 'finished' }, status: 'finished' });
      } else if (name === 'verifier') {
        results.submit(threadId, { role: 'verifier', result: { verdict: 'covered', findings: [] }, verdict: 'covered', findings: [] });
      } else if (name === 'reviewer') {
        results.submit(threadId, { role: 'reviewer', result: { verdict: 'approve', findings: [] }, verdict: 'approve', findings: [] });
      }
      return { threadId, outcome: { status: 'completed' } };
    },
  };
}

/** A planned run, its plan committed: the units `ids`, `pending`. */
function plannedRun(ids: string[], review: boolean): void {
  const file = newWorkflowRunFile({
    id: RUN_ID,
    workflow: DECL.workflow.name,
    input: INPUT,
    createdBy: 'user',
    baseSha: gitIn('rev-parse', 'HEAD').trim(),
    settings: { [REAL.stepRun.maxRoundsKey]: 3, [IMPLEMENTATION_REVIEW_KEY]: review },
  });
  file.steps = ids.map((id) => ({ id, fields: {}, status: 'pending' as const, round: 0, baseSha: null, result: null, findings: [] }));
  writeWorkflowRunFile(runsRootAbs(), file);
  gitIn('add', RUNS_DIR);
  gitIn('commit', '-q', '-m', `Plan of workflow run ${RUN_ID}`, '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: ${STEP_PLAN}`);
}

const subjects = () => gitIn('log', '--format=%s').trim().split('\n');

/** The roles of the sub-threads the run made, from the thread store. */
function subThreadRoles(): string[] {
  const rows = chatDb.prepare('SELECT workflow_step_pin AS pin FROM chat_thread WHERE workflow_step_pin IS NOT NULL').all() as { pin: string }[];
  return rows.map((r) => (JSON.parse(r.pin) as { role: string }).role);
}

beforeEach(() => {
  resetLoopLocksForTests();
  codeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-run-loop-'));
  fs.mkdirSync(path.join(codeRepo, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(codeRepo, 'README.md'), '# code\n');
  gitIn('add', 'README.md');
  gitIn('commit', '-q', '-m', 'initial');
  chatDb = new Database(':memory:');
  chatDb.pragma('foreign_keys = ON');
  runMigrations(chatDb);
  chat = new ChatService(chatDb);
  results = new PendingWorkflowResults();
  turns = [];
  emptyUnits = new Set();
});

afterEach(() => {
  resetLoopLocksForTests();
  chatDb.close();
  fs.rmSync(codeRepo, { recursive: true, force: true });
});

describe('the reviewer is switched by the setting review (M65 h14yypvd)', () => {
  it('[ac:ac-przy-review-false-unit-przechodzi-z-v] with the setting review false the unit goes on after the verifier: no sub-thread of the node reviewer', async () => {
    plannedRun(['u1'], false);
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await expect(started.run).resolves.toMatchObject({ state: 'done' });
    expect(turns).toEqual(['builder@u1', 'verifier@u1']);
    expect(turns.some((t) => t.startsWith('reviewer@'))).toBe(false);
    expect(subThreadRoles()).not.toContain('reviewer');
    expect(subjects()).toContain('step u1');
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.done).toBe(true);
    expect(file.waiting).toBeNull();
  });

  it('with the setting review true the reviewer runs after the verifier', async () => {
    plannedRun(['u1'], true);
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await expect(started.run).resolves.toMatchObject({ state: 'done' });
    expect(turns).toEqual(['builder@u1', 'verifier@u1', 'reviewer@u1']);
    expect(subThreadRoles()).toContain('reviewer');
  });
});

describe('a unit that changed nothing goes on (M65 zz8f1kjj: unitCommit/empty → unitGateOn)', () => {
  it('[ac:ac-unit-przebiegu-brief-implementation-k] the empty unit is passed without a commit and without waiting; the next unit runs and is committed', async () => {
    expect(REAL.stepRun.emptyStepPassesOn).toBe(true);
    emptyUnits = new Set(['u1']);
    plannedRun(['u1', 'u2'], false);
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await expect(started.run).resolves.toMatchObject({ state: 'done' });
    expect(turns).toEqual(['builder@u1', 'verifier@u1', 'builder@u2', 'verifier@u2']);
    const log = subjects();
    expect(log).toContain('step u2');
    expect(log).not.toContain('step u1');
    expect(log.some((s) => s.startsWith('Waiting of workflow run'))).toBe(false);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.done).toBe(true);
    expect(file.waiting).toBeNull();
    expect(file.decisions).toEqual([]);
    const [u1, u2] = file.steps as { status: string; committedEmpty?: boolean }[];
    expect(u1).toMatchObject({ status: 'committed', committedEmpty: true });
    expect(u2!.status).toBe('committed');
    expect(u2!.committedEmpty).toBeUndefined();
  });
});
