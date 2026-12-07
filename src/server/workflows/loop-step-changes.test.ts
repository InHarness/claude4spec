/**
 * 2.1.115 — M66 (Workflow Runs), `g7e2ozoz`: the loop never makes a commit
 * that changes only the run file, save the plan commit and the close commit.
 * A step whose commit scope holds no change outside the run file is not
 * committed: it goes back to `writing` with one more round and the run waits
 * with `unclear-state` (or `max-rounds` past the round limit). A step with a
 * real change in its scope is committed.
 *
 * The loop runs for real over a temporary code repository with real git; the
 * run is resumed with the answer to `unclear-state` at a step in `assessing`
 * with no step assessment, so it goes straight to the step's commit and no
 * role turn runs. A plain resume of the interrupted run (M66 `surkms5e`)
 * starts the step anew on a clean scope and waits `unclear-state` on a dirty
 * one; the answer to that question starts the step anew on those changes.
 *
 * 2.1.121 (M66 `g7e2ozoz`, `vhzwphy5`): the step commit carries the files
 * changed in the step's turn — the tree's difference against the run file's
 * `treeSnapshot` — in any project of the repository, and the run file without
 * its snapshot; a file changed before the run that the turn left as it was,
 * an ignored file and the Remote Run records directory stay out of it.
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
import { STEP_PLAN, STEP_WAITING, TRAILER_STEP, TRAILER_WORKFLOW_RUN } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { takeTreeSnapshot } from './posture.js';
import { stepResultsReport } from './report.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { newWorkflowRunFile, readWorkflowRunFile, writeWorkflowRunFile } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const INPUT = { kind: 'brief', projectId: 'app-spec', path: 'b.md' };
const MAX_ROUNDS = 3;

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
  workflow: { name: 'code-flow', input: { kind: 'brief', project: 'spec' }, commitRepository: 'code', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('planner', 'planning'), role('builder', 'writing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: 'demo.gates' },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step s1', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: stepResultsReport,
  settingsFields: [],
};

let codeRepo: string;
let chatDb: Database.Database;
let chat: ChatService;
let turns: number;

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: codeRepo, encoding: 'utf8' });
}

function runsRootAbs() {
  return { rootId: 'workflow-runs', dir: path.join(codeRepo, RUNS_DIR) };
}

function project(over: Partial<WorkflowStartProject> = {}): WorkflowStartProject {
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
    ...over,
  };
}

/** Real git (no `git` stub): the commit of the step is made, or not, in the temporary repository. */
function deps(decl: WorkflowDeclaration = DECL): WorkflowLoopDeps {
  return {
    registry: new Map([[decl.workflow.name, decl]]),
    results: new PendingWorkflowResults(),
    memory: new WorkflowLoopMemory(),
    workflowThreads: {
      findByRunPath: (runPath) => chat.findWorkflowThreadByRunPath(runPath),
      create: (input) => createWorkflowThread(chat, input),
    },
    runTurn: async () => {
      turns++;
      throw new Error('no role turn is expected: the step goes straight to its commit');
    },
  };
}

/**
 * A planned run, its plan committed: step `s1` in `assessing` at `round`
 * (no step assessment, so the loop goes to its commit), `s2` pending — so a
 * gate after `s1` is set together with `committed`.
 */
function plannedRun(round: number, waitingUnclear = true, gates: string[] = ['step']): void {
  const initial = gitIn('rev-parse', 'HEAD').trim();
  const file = newWorkflowRunFile({
    id: RUN_ID,
    workflow: DECL.workflow.name,
    input: INPUT,
    createdBy: 'user',
    baseSha: initial,
    settings: { 'demo.maxRounds': MAX_ROUNDS, 'demo.gates': gates },
  });
  file.steps = [
    { id: 's1', fields: {}, status: 'assessing', round, baseSha: null, result: { status: 'finished' }, findings: [] },
    { id: 's2', fields: {}, status: 'pending', round: 0, baseSha: null, result: null, findings: [] },
  ];
  writeWorkflowRunFile(runsRootAbs(), file);
  gitIn('add', RUNS_DIR);
  gitIn('commit', '-q', '-m', `Plan of workflow run ${RUN_ID}`, '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: ${STEP_PLAN}`);
  // The step's base is the plan commit; the run file changes in the working tree only, as in a run.
  const planned = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
  (planned.steps[0] as { baseSha: string | null }).baseSha = gitIn('rev-parse', 'HEAD').trim();
  // 2.1.115 (M66 `surkms5e`): a plain resume of an interrupted run starts a step in progress
  // anew (or asks on a dirty scope); the answer to `unclear-state` takes the tree as expected
  // and lets `s1` go on to its commit.
  if (waitingUnclear) planned.waiting = { at: { step: 's1' }, since: new Date().toISOString(), reason: 'unclear-state', question: 'Take the tree as expected?' };
  writeWorkflowRunFile(runsRootAbs(), planned);
}

const ANSWER = 'Take the tree as it is.';

const RUN_FILE = `${RUNS_DIR}/${RUN_ID}.json`;

/** 2.1.121: the snapshot of the tree as the loop takes it before the step's first sub-thread, written into the working layer. */
async function snapshotNow(excluded: string[] = []): Promise<Record<string, string>> {
  const taken = await takeTreeSnapshot({ runFile: RUN_FILE, excluded }, codeRepo);
  if (!taken.ok) throw new Error(taken.message);
  const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
  file.treeSnapshot = taken.snapshot;
  writeWorkflowRunFile(runsRootAbs(), file);
  return taken.snapshot;
}

function headFiles(): string[] {
  return gitIn('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort();
}

function commitCount(): number {
  return Number(gitIn('rev-list', '--count', 'HEAD').trim());
}

/**
 * 2.1.116 (M66 `g7e2ozoz`): the newest commit is a commit `waiting` of the run —
 * trailer `C4s-Step: waiting`, the run file alone — with `reason` in its file.
 */
function expectWaitingCommit(reason: string): void {
  const message = gitIn('log', '-1', '--format=%B');
  expect(message).toContain(`${TRAILER_WORKFLOW_RUN}: ${RUN_ID}`);
  expect(message).toContain(`${TRAILER_STEP}: ${STEP_WAITING}`);
  const files = gitIn('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean);
  expect(files).toEqual([`${RUNS_DIR}/${RUN_ID}.json`]);
  const committed = JSON.parse(gitIn('show', `HEAD:${RUNS_DIR}/${RUN_ID}.json`)) as { waiting: { reason: string } | null };
  expect(committed.waiting?.reason).toBe(reason);
}

beforeEach(() => {
  resetLoopLocksForTests();
  codeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-step-changes-'));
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
  turns = 0;
});

afterEach(() => {
  resetLoopLocksForTests();
  chatDb.close();
  fs.rmSync(codeRepo, { recursive: true, force: true });
});

describe('a step commit needs a change outside the run file (M66 g7e2ozoz)', () => {
  it('[ac:ac-petla-nie-robi-commitu-ktory-zmienia] a step that left only the run file changed is not committed: back to `writing`, one more round, `waiting: unclear-state`', async () => {
    plannedRun(1);
    const head = gitIn('rev-parse', 'HEAD').trim();
    const count = commitCount();
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    // No step commit was made: only the commit `waiting` (2.1.116), with the run file alone.
    expect(gitIn('rev-parse', 'HEAD~1').trim()).toBe(head);
    expect(commitCount()).toBe(count + 1);
    expectWaitingCommit('unclear-state');
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    // The gate set together with `committed` is gone: the run waits with `unclear-state`.
    expect(file.waiting?.reason).toBe('unclear-state');
    expect(file.waiting?.at).toEqual({ step: 's1' });
    const s1 = file.steps[0] as { status: string; round: number };
    expect(s1.status).toBe('writing');
    expect(s1.round).toBe(2);
    expect(turns).toBe(0);
  });

  it('past the round limit the same step waits with `max-rounds`, back to `writing` without a new round', async () => {
    plannedRun(MAX_ROUNDS);
    const count = commitCount();
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'max-rounds' });
    // Only the commit `waiting` (2.1.116).
    expect(commitCount()).toBe(count + 1);
    expectWaitingCommit('max-rounds');
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.waiting?.reason).toBe('max-rounds');
    const s1 = file.steps[0] as { status: string; round: number };
    expect(s1.status).toBe('writing');
    expect(s1.round).toBe(MAX_ROUNDS);
  });

  it('[ac:ac-petla-nie-robi-commitu-ktory-zmienia] a step with a real change in its scope is committed, its gate kept', async () => {
    plannedRun(1);
    const count = commitCount();
    fs.writeFileSync(path.join(codeRepo, 'src.ts'), 'export {};\n');
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'gate' });
    expect(commitCount()).toBe(count + 1);
    const message = gitIn('log', '-1', '--format=%B');
    expect(message).toContain(`${TRAILER_WORKFLOW_RUN}: ${RUN_ID}`);
    expect(message).toContain(`${TRAILER_STEP}: s1`);
    const files = gitIn('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean);
    expect(files).toContain('src.ts');
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect((file.steps[0] as { status: string }).status).toBe('committed');
    expect(file.waiting?.reason).toBe('gate');
    expect(turns).toBe(0);
  });
});

/**
 * 2.1.122 (M65 `zz8f1kjj`): a workflow whose step commit node leads on from its port `empty`
 * (brief-implementation: `unitCommit`/`empty` → `unitGateOn`) — a step that changed no file
 * passes on to the next step without a commit and without `waiting`.
 */
const EMPTY_PASSES: WorkflowDeclaration = { ...DECL, stepRun: { ...DECL.stepRun, emptyStepPassesOn: true } };

function commitsOfStep(stepId: string): number {
  return gitIn('log', '--format=%B').split('\n').filter((line) => line.trim() === `${TRAILER_STEP}: ${stepId}`).length;
}

describe('the port `empty` of the step commit node leads on (M65 zz8f1kjj)', () => {
  it('[ac:ac-unit-przebiegu-brief-implementation-k] a step that changed nothing goes on to the next step: no commit, no `waiting`', async () => {
    plannedRun(1, true, []);
    await snapshotNow();
    const count = commitCount();
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps(EMPTY_PASSES));
    // The next step entered `writing` and its writing role's turn was ordered (and fails here).
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(turns).toBe(1);
    // No commit at all: neither a step commit of s1 nor a commit `waiting`.
    expect(commitCount()).toBe(count);
    expect(commitsOfStep('s1')).toBe(0);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.waiting).toBeNull();
    const [s1, s2] = file.steps as { status: string; committedEmpty?: boolean; round: number }[];
    expect(s1).toMatchObject({ status: 'committed', committedEmpty: true });
    expect(s2).toMatchObject({ status: 'writing', round: 1 });
  });

  it('[ac:ac-unit-przebiegu-brief-implementation-k] the gate after an empty step still stands: `waiting: gate`, committed alone, the step kept as committed', async () => {
    plannedRun(1);
    await snapshotNow();
    const count = commitCount();
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps(EMPTY_PASSES));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'gate' });
    expect(turns).toBe(0);
    expect(commitCount()).toBe(count + 1);
    expectWaitingCommit('gate');
    expect(commitsOfStep('s1')).toBe(0);
    // The durable layer keeps the empty step committed: it has no commit of its own by design.
    const committed = JSON.parse(gitIn('show', `HEAD:${RUN_FILE}`)) as { steps: { status: string; committedEmpty?: boolean }[] };
    expect(committed.steps[0]).toMatchObject({ status: 'committed', committedEmpty: true });
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.waiting).toMatchObject({ reason: 'gate', at: { step: 's1' } });
  });

  it('without the port `empty` leading on, the same step still waits with `unclear-state`', async () => {
    plannedRun(1, true, []);
    await snapshotNow();
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    expect((readWorkflowRunFile(runsRootAbs(), RUN_ID)!.steps[0] as { committedEmpty?: boolean }).committedEmpty).toBeUndefined();
  });
});

describe('the step commit carries the files changed in the turn (M66 g7e2ozoz, vhzwphy5)', () => {
  it('[ac:ac-plik-zmieniony-przed-startem-przebieg] [ac:ac-commit-kroku-niesie-plik-zmieniony-w] a file changed before the snapshot and left alone stays out; a file of another project changed in the turn goes in', async () => {
    fs.mkdirSync(path.join(codeRepo, 'other'), { recursive: true });
    fs.writeFileSync(path.join(codeRepo, 'other', 'before.md'), 'changed before the run\n');
    plannedRun(1);
    const snapshot = await snapshotNow();
    expect(Object.keys(snapshot)).toEqual(['other/before.md']);
    // The turn: a file of the run's project and a file of another project of the repository.
    fs.writeFileSync(path.join(codeRepo, 'src.ts'), 'export {};\n');
    fs.writeFileSync(path.join(codeRepo, 'other', 'during.md'), 'changed in the turn\n');
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'gate' });
    expect(gitIn('log', '-1', '--format=%B')).toContain(`${TRAILER_STEP}: s1`);
    expect(headFiles()).toEqual(['other/during.md', RUN_FILE, 'src.ts'].sort());
    // The file changed before the run is still uncommitted, untouched.
    expect(gitIn('status', '--porcelain', '--', 'other/before.md').trim()).not.toBe('');
  });

  it('a file changed before the snapshot and changed again in the turn goes in', async () => {
    fs.writeFileSync(path.join(codeRepo, 'README.md'), '# code, before\n');
    plannedRun(1);
    await snapshotNow();
    fs.writeFileSync(path.join(codeRepo, 'README.md'), '# code, in the turn\n');
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'gate' });
    expect(headFiles()).toEqual(['README.md', RUN_FILE].sort());
  });

  it('a turn that changed only files changed before the run counts as no change: no step commit, `waiting: unclear-state`', async () => {
    fs.writeFileSync(path.join(codeRepo, 'before.md'), 'changed before the run\n');
    plannedRun(1);
    await snapshotNow();
    const count = commitCount();
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    expect(commitCount()).toBe(count + 1);
    expectWaitingCommit('unclear-state');
  });

  it('[ac:ac-przy-zakresie-commitu-cale-drzewo-bez] an ignored file changed in the turn stays out of the step commit', async () => {
    fs.writeFileSync(path.join(codeRepo, '.gitignore'), 'dist/\n');
    gitIn('add', '.gitignore');
    gitIn('commit', '-q', '-m', 'ignore dist');
    plannedRun(1);
    await snapshotNow();
    fs.mkdirSync(path.join(codeRepo, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(codeRepo, 'dist', 'out.js'), 'built\n');
    fs.writeFileSync(path.join(codeRepo, 'src.ts'), 'export {};\n');
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'gate' });
    expect(headFiles()).toEqual([RUN_FILE, 'src.ts'].sort());
  });

  it('[ac:ac-plik-w-katalogu-rekordow-remote-runow] a file of the Remote Run records directory changed in the turn stays out of the step commit', async () => {
    plannedRun(1);
    await snapshotNow(['records']);
    fs.mkdirSync(path.join(codeRepo, 'records', 'run-1'), { recursive: true });
    fs.writeFileSync(path.join(codeRepo, 'records', 'run-1', 'record.json'), '{}\n');
    fs.writeFileSync(path.join(codeRepo, 'src.ts'), 'export {};\n');
    const records = project({ remoteRunRecordsDir: () => path.join(codeRepo, 'records') });
    const started = await startWorkflowRun(records, { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'gate' });
    expect(headFiles()).toEqual([RUN_FILE, 'src.ts'].sort());
    expect(gitIn('status', '--porcelain', '--', 'records').trim()).not.toBe('');
  });

  it('the snapshot is working layer only: the committed run file has none, and the commit clears it from the tree', async () => {
    plannedRun(1);
    await snapshotNow();
    fs.writeFileSync(path.join(codeRepo, 'src.ts'), 'export {};\n');
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'gate' });
    const committed = JSON.parse(gitIn('show', `HEAD:${RUN_FILE}`)) as Record<string, unknown>;
    expect('treeSnapshot' in committed).toBe(false);
    expect(readWorkflowRunFile(runsRootAbs(), RUN_ID)!.treeSnapshot ?? null).toBeNull();
  });

  it('[ac:ac-commit-kroku-nie-zmienia-refa-biezace] the step commit moves the current branch only locally: nothing is pushed', async () => {
    const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-step-changes-remote-'));
    try {
      execFileSync('git', ['init', '-q', '--bare'], { cwd: remote });
      gitIn('remote', 'add', 'origin', remote);
      const branch = gitIn('rev-parse', '--abbrev-ref', 'HEAD').trim();
      gitIn('push', '-q', 'origin', branch);
      const upstream = execFileSync('git', ['rev-parse', branch], { cwd: remote, encoding: 'utf8' }).trim();
      plannedRun(1);
      await snapshotNow();
      fs.writeFileSync(path.join(codeRepo, 'src.ts'), 'export {};\n');
      const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
      await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'gate' });
      expect(gitIn('log', '-1', '--format=%B')).toContain(`${TRAILER_STEP}: s1`);
      expect(execFileSync('git', ['rev-parse', branch], { cwd: remote, encoding: 'utf8' }).trim()).toBe(upstream);
    } finally {
      fs.rmSync(remote, { recursive: true, force: true });
    }
  });
});

describe('a resume of an interrupted run on the same machine (M66 surkms5e)', () => {
  it('[ac:ac-wznowienie-przebiegu-interrupted-na-t-2] on a clean tree the interrupted step starts anew in a fresh sub-thread', async () => {
    plannedRun(2, false);
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    // The writing role's turn is ordered (and fails here): the step did not go on to its commit.
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(turns).toBe(1);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    const s1 = file.steps[0] as { status: string; round: number; result: unknown };
    expect(s1.status).toBe('writing');
    expect(s1.round).toBe(1);
    expect(s1.result).toBeNull();
    expect(file.waiting).toBeNull();
  });

  it('[ac:ac-wznowienie-przebiegu-interrupted-na-t] [ac:ac-krok-przerwanego-przebiegu-powtarza-s] with a changed file and no snapshot (a run file of an older version) the run waits `unclear-state`, the step unchanged; after the answer the step starts anew on those changes', async () => {
    plannedRun(1, false);
    const count = commitCount();
    fs.writeFileSync(path.join(codeRepo, 'src.ts'), 'export {};\n');
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    expect(turns).toBe(0);
    // Only the commit `waiting` (2.1.116): the changes in the tree stay out of it.
    expect(commitCount()).toBe(count + 1);
    expectWaitingCommit('unclear-state');
    expect(gitIn('status', '--porcelain', '--', 'src.ts').trim()).not.toBe('');
    let file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.waiting).toMatchObject({ reason: 'unclear-state', at: { step: 's1' } });
    expect((file.steps[0] as { status: string }).status).toBe('assessing');
    // The answer takes the tree as expected and the step repeats: the writing role's turn is
    // ordered (and fails here) instead of the interrupted phase going on to the commit.
    const answered = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
    await expect(answered.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(turns).toBe(1);
    expect(commitCount()).toBe(count + 1);
    file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    const s1 = file.steps[0] as { status: string; round: number; result: unknown; baseSha: string | null };
    expect(s1.status).toBe('writing');
    expect(s1.round).toBe(1);
    expect(s1.result).toBeNull();
    expect(s1.baseSha).toBe(gitIn('rev-parse', 'HEAD').trim());
    expect(file.waiting).toBeNull();
    // The engine undid nothing in the tree.
    expect(fs.existsSync(path.join(codeRepo, 'src.ts'))).toBe(true);
  });

  it('[ac:ac-wznowienie-przebiegu-interrupted-na-t-2] 2.1.121: files changed before the step\'s snapshot and left as they were do not stop the restart — the step starts anew in a fresh sub-thread', async () => {
    fs.mkdirSync(path.join(codeRepo, 'other'), { recursive: true });
    fs.writeFileSync(path.join(codeRepo, 'other', 'before.md'), 'changed before the run\n');
    fs.writeFileSync(path.join(codeRepo, 'README.md'), '# code, before the step\n');
    plannedRun(2, false);
    const snapshot = await snapshotNow();
    expect(Object.keys(snapshot).sort()).toEqual(['README.md', 'other/before.md']);
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(turns).toBe(1);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.waiting).toBeNull();
    expect((file.steps[0] as { status: string; round: number }).status).toBe('writing');
    // The restarted step keeps the snapshot it was interrupted with.
    expect(file.treeSnapshot).toEqual(snapshot);
  });

  it('[ac:ac-wznowienie-przebiegu-interrupted-na-t] 2.1.121: files changed since the step\'s snapshot give `waiting: unclear-state` naming only them; after the answer the step repeats with the same snapshot', async () => {
    fs.writeFileSync(path.join(codeRepo, 'before.md'), 'changed before the run\n');
    plannedRun(1, false);
    const snapshot = await snapshotNow();
    const count = commitCount();
    // What the interrupted role left in the tree.
    fs.writeFileSync(path.join(codeRepo, 'src.ts'), 'export {};\n');
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    expect(turns).toBe(0);
    expect(commitCount()).toBe(count + 1);
    expectWaitingCommit('unclear-state');
    let file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.waiting?.question).toContain('src.ts');
    expect(file.waiting?.question).not.toContain('before.md');
    expect((file.steps[0] as { status: string }).status).toBe('assessing');
    // The answer takes the tree as expected: the step repeats, its snapshot unchanged, so its
    // commit will carry the files changed since that same snapshot.
    const answered = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
    await expect(answered.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(turns).toBe(1);
    file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect((file.steps[0] as { status: string }).status).toBe('writing');
    expect(file.treeSnapshot).toEqual(snapshot);
  });
});
