/**
 * 2.1.116 — M66 (Workflow Runs): the waiting and the resume of a run.
 *
 *  - `g7e2ozoz`: every `waiting` that does not enter a step commit is
 *    committed right after it is written — the run file alone, in its durable
 *    layer with `waiting` and `decisions`, trailer `C4s-Step: waiting`;
 *  - `1pt9rpzs`, `2cfcivj6`: a resume on another machine (a fresh clone, the
 *    next Remote Run) starts from the run's last commit and restarts the first
 *    step that is not `committed` in a fresh sub-thread, with the answer as its
 *    instruction, at every reason;
 *  - `surkms5e`, `1rjdg8u6`: HEAD may be a descendant of the run's last commit
 *    whose commits touch none of the run's files (2.1.121: the run file and
 *    the files the run's commits changed since `baseSha`, the start commit aside);
 *  - `0funew1v`: the directory of the Remote Run records lies outside the
 *    commit scope and the cleanliness check, also with the whole tree.
 *
 * The loop runs for real over temporary repositories with real git; the role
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
import { createWorkflowThread, type OpenThreadAndRunTurnInput, type OpenThreadAndRunTurnResult } from '../services/server-turn.js';
import { homeRunsDir } from '../workspace/home-workspace.js';
import { STEP_PLAN, STEP_START, STEP_WAITING, TRAILER_STEP, TRAILER_WORKFLOW_RUN, type WorkflowRunFile } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { stepResultsReport } from './report.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { newWorkflowRunFile, readWorkflowRunFile, writeWorkflowRunFile } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import { WorkflowStartRefusalError, type WorkflowStartProject } from './start.js';
import { testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const RUN_FILE = `${RUNS_DIR}/${RUN_ID}.json`;
const INPUT = { kind: 'brief', projectId: 'app-spec', path: 'b.md' };
const ANSWER = 'Split the step in two and go on.';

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
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: stepResultsReport,
  settingsFields: [],
};

let repo: string;
let chatDb: Database.Database;
let chat: ChatService;
let turns: OpenThreadAndRunTurnInput[];
const cleanup: string[] = [];

function gitAt(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
}
const gitIn = (...args: string[]) => gitAt(repo, ...args);

function configure(dir: string): void {
  gitAt(dir, 'config', 'user.email', 't@example.com');
  gitAt(dir, 'config', 'user.name', 'Test');
  gitAt(dir, 'config', 'commit.gpgsign', 'false');
}

function runsRootAbs(dir = repo) {
  return { rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) };
}

/** The workspace home is the repository: the Remote Run records lie in `<repo>/.claude4spec/runs`. */
function project(dir = repo): WorkflowStartProject {
  const runsRoot = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const roots = {
    byKind: (kind: string) => (kind === 'workflow-runs' ? [runsRoot] : []),
    list: () => [runsRoot],
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: 'codebase-app',
    projectDir: dir,
    roots,
    capabilities: { has: () => true },
    repoRootFor: (repository) => (repository === 'code' ? dir : null),
    readSetting: () => undefined,
    workflowSource: testWorkflowSource([DECL]),
    remoteRunRecordsDir: () => homeRunsDir(dir),
  };
}

/** Real git; `turn` answers every role turn (default: the turn fails, so the run stops `interrupted`). */
function deps(turn?: (input: OpenThreadAndRunTurnInput) => Promise<OpenThreadAndRunTurnResult>, db: ChatService = chat): WorkflowLoopDeps {
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    results: new PendingWorkflowResults(),
    memory: new WorkflowLoopMemory(),
    workflowThreads: {
      findByRunPath: (runPath) => db.findWorkflowThreadByRunPath(runPath),
      create: (input) => createWorkflowThread(db, input),
    },
    runTurn: async (input) => {
      turns.push(input);
      if (turn) return turn(input);
      throw new Error('stub turn: the run stops here');
    },
  };
}

/**
 * A planned run, its plan committed: `s1` and `s2` pending. With `waiting`, a
 * commit `waiting` of the run file follows, carrying that `waiting` — the
 * history a run that waited leaves for a fresh clone.
 */
function plannedRun(waiting?: WorkflowRunFile['waiting']): void {
  const file = newWorkflowRunFile({
    id: RUN_ID,
    workflow: DECL.workflow.name,
    input: INPUT,
    createdBy: 'user',
    baseSha: gitIn('rev-parse', 'HEAD').trim(),
    settings: { 'demo.maxRounds': 3 },
  });
  file.steps = [
    { id: 's1', fields: {}, status: 'pending', round: 0, baseSha: null, result: null, findings: [] },
    { id: 's2', fields: {}, status: 'pending', round: 0, baseSha: null, result: null, findings: [] },
  ];
  writeWorkflowRunFile(runsRootAbs(), file);
  gitIn('add', RUNS_DIR);
  gitIn('commit', '-q', '-m', `Plan of workflow run ${RUN_ID}`, '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: ${STEP_PLAN}`);
  if (!waiting) return;
  file.waiting = waiting;
  writeWorkflowRunFile(runsRootAbs(), file);
  gitIn('add', RUNS_DIR);
  gitIn('commit', '-q', '-m', `Waiting of workflow run ${RUN_ID}`, '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: ${STEP_WAITING}`);
}

function committedRunFile(dir = repo, ref = 'HEAD'): WorkflowRunFile {
  return JSON.parse(gitAt(dir, 'show', `${ref}:${RUN_FILE}`)) as WorkflowRunFile;
}

function newChat(): ChatService {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  return new ChatService(db);
}

beforeEach(() => {
  resetLoopLocksForTests();
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-waiting-resume-'));
  cleanup.push(repo);
  fs.mkdirSync(path.join(repo, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  configure(repo);
  fs.writeFileSync(path.join(repo, 'README.md'), '# code\n');
  gitIn('add', 'README.md');
  gitIn('commit', '-q', '-m', 'initial');
  chatDb = new Database(':memory:');
  chatDb.pragma('foreign_keys = ON');
  runMigrations(chatDb);
  chat = new ChatService(chatDb);
  turns = [];
});

afterEach(() => {
  resetLoopLocksForTests();
  chatDb.close();
  for (const dir of cleanup.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('the commit `waiting` (M66 g7e2ozoz)', () => {
  it('[ac:ac-przebieg-ktory-zapisal-waiting-role-q] a run that wrote `waiting: role-question` has that `waiting` in the run file of its last commit', async () => {
    plannedRun();
    const started = await startWorkflowRun(
      project(),
      { kind: 'resume', id: RUN_ID },
      deps(async () => ({ threadId: 'sub-1', outcome: { status: 'completed' }, question: 'Which module owns the parser?' })),
    );
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'role-question' });

    // The last commit of the run is the commit `waiting`: trailers, the run file alone.
    const message = gitIn('log', '-1', '--format=%B');
    expect(message).toContain(`${TRAILER_WORKFLOW_RUN}: ${RUN_ID}`);
    expect(message).toContain(`${TRAILER_STEP}: ${STEP_WAITING}`);
    expect(gitIn('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean)).toEqual([RUN_FILE]);

    // The committed file carries the `waiting`, in the durable layer: the step in progress is `pending` there.
    const committed = committedRunFile();
    expect(committed.waiting).toMatchObject({ reason: 'role-question', question: 'Which module owns the parser?', at: { step: 's1' } });
    expect((committed.steps[0] as { status: string }).status).toBe('pending');
    // The working layer stays in the tree for a resume on this machine.
    const working = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect((working.steps[0] as { status: string }).status).toBe('writing');
    expect(working.waiting?.reason).toBe('role-question');
  });

  it('[section:g7e2ozoz] the changes of the commit scope stay out of the commit `waiting`', async () => {
    plannedRun();
    const started = await startWorkflowRun(
      project(),
      { kind: 'resume', id: RUN_ID },
      deps(async () => {
        fs.writeFileSync(path.join(repo, 'src.ts'), 'export {};\n');
        return { threadId: 'sub-1', outcome: { status: 'completed' }, question: 'Go on?' };
      }),
    );
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'role-question' });
    expect(gitIn('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean)).toEqual([RUN_FILE]);
    expect(gitIn('status', '--porcelain', '--', 'src.ts').trim()).toBe('?? src.ts');
  });
});

describe('a resume in a fresh clone (M66 2cfcivj6, 1pt9rpzs)', () => {
  function cloneOf(): string {
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-waiting-clone-'));
    cleanup.push(clone);
    execFileSync('git', ['clone', '-q', repo, clone]);
    configure(clone);
    return clone;
  }

  it('[ac:ac-wznowienie-z-odpowiedzia-przebiegu-cz] an answer to `unclear-state`, in a fresh clone with the run\'s last commit, restarts the step `at` with the answer as its instruction', async () => {
    plannedRun({ at: { step: 's1' }, since: new Date().toISOString(), reason: 'unclear-state', question: 'HEAD moved. Take it as expected?' });
    const clone = cloneOf();
    const cloneChat = newChat();
    const started = await startWorkflowRun(project(clone), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps(undefined, cloneChat));
    await started.run;
    // The step `at` restarted: the writing role's turn in a fresh sub-thread of step s1, the answer in its prompt.
    expect(turns.length).toBeGreaterThan(0);
    const first = turns[0]!;
    expect(first.thread).toMatchObject({ workflowStepPin: { runPath: `${RUN_ID}.json`, role: 'builder', stepId: 's1' } });
    expect(first.thread).not.toHaveProperty('threadId');
    expect(first.prompt).toContain(ANSWER);
    // The answer is a decision of the run.
    const file = readWorkflowRunFile(runsRootAbs(clone), RUN_ID)!;
    expect(file.decisions).toEqual([expect.objectContaining({ reason: 'unclear-state', answer: ANSWER, at: { step: 's1' } })]);
  });

  it('[section:2cfcivj6] an answer to `max-rounds` in a fresh clone restarts the first step not `committed` with the answer as its instruction, not as a finding', async () => {
    plannedRun({ at: { step: 's1' }, since: new Date().toISOString(), reason: 'max-rounds', question: 'The limit of rounds is reached. How to go on?' });
    const clone = cloneOf();
    const started = await startWorkflowRun(project(clone), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps(undefined, newChat()));
    await started.run;
    expect(turns[0]!.thread).toMatchObject({ workflowStepPin: { stepId: 's1' } });
    expect(turns[0]!.prompt).toContain(ANSWER);
    const s1 = readWorkflowRunFile(runsRootAbs(clone), RUN_ID)!.steps[0] as { findings: unknown[]; round: number };
    expect(s1.findings).toEqual([]);
    expect(s1.round).toBe(1);
  });
});

describe('the HEAD rule (M66 surkms5e, 1rjdg8u6)', () => {
  it('[ac:ac-wznowienie-z-head-ktory-nad-ostatnim] a resume with HEAD whose only commit above the run\'s last commit is a Remote Run record does not give `409 WORKFLOW_HEAD_MOVED`', async () => {
    plannedRun();
    const record = path.join(homeRunsDir(repo), 'run-1', 'record.json');
    fs.mkdirSync(path.dirname(record), { recursive: true });
    fs.writeFileSync(record, '{}\n');
    gitIn('add', '.claude4spec/runs');
    gitIn('commit', '-q', '-m', 'Run record run-1');
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await started.run;
    // The step's precondition held too: the writing role's turn was ordered.
    expect(turns).toHaveLength(1);
    expect(turns[0]!.thread).toMatchObject({ workflowStepPin: { stepId: 's1' } });
  });

  it('[ac:ac-wznowienie-z-head-ktory-nad-ostatnim-3] a resume with HEAD whose commits above the run\'s last commit change only files the run never committed does not give `409 WORKFLOW_HEAD_MOVED`', async () => {
    plannedRun();
    // README.md and NOTES.md are no files of the run: neither was committed by it.
    fs.writeFileSync(path.join(repo, 'README.md'), '# changed outside the run\n');
    fs.writeFileSync(path.join(repo, 'NOTES.md'), 'notes\n');
    gitIn('add', 'README.md', 'NOTES.md');
    gitIn('commit', '-q', '-m', 'outside the run');
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await started.run;
    // The step's precondition held too: the writing role's turn was ordered.
    expect(turns).toHaveLength(1);
  });

  it('[ac:ac-wznowienie-z-head-ktory-nad-ostatnim-4] a resume with HEAD whose commit above the run\'s last commit changes only a file the start commit brought in does not give `WORKFLOW_HEAD_MOVED`', async () => {
    // The start commit of the run: the project's uncommitted brief, before `baseSha`.
    fs.writeFileSync(path.join(repo, 'b.md'), '# brief\n');
    gitIn('add', 'b.md');
    gitIn('commit', '-q', '-m', `Start of workflow run ${RUN_ID}`, '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: ${STEP_START}`);
    plannedRun();
    fs.writeFileSync(path.join(repo, 'b.md'), '# brief, edited after the start\n');
    gitIn('commit', '-q', '-am', 'edit of the brief');
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await started.run;
    expect(turns).toHaveLength(1);
  });

  it('[ac:ac-wznowienie-z-head-ktory-nad-ostatnim-2] a resume with HEAD that has, above the run\'s last commit, a commit changing a file the run committed earlier gives `409 WORKFLOW_HEAD_MOVED`', async () => {
    plannedRun();
    // A step commit of the run: src.ts is a file of the run from here on.
    fs.writeFileSync(path.join(repo, 'src.ts'), 'export {};\n');
    gitIn('add', 'src.ts');
    gitIn('commit', '-q', '-m', 'step', '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: s1`);
    fs.writeFileSync(path.join(repo, 'src.ts'), 'export const x = 1;\n');
    gitIn('commit', '-q', '-am', 'outside the run');
    const err = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps()).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(WorkflowStartRefusalError);
    expect((err as WorkflowStartRefusalError).code).toBe('WORKFLOW_HEAD_MOVED');
    expect((err as WorkflowStartRefusalError).status).toBe(409);
    expect(turns).toEqual([]);
  });

  it('[section:surkms5e] a commit above the run\'s last commit that changes the run file gives `409 WORKFLOW_HEAD_MOVED`', async () => {
    plannedRun();
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    file.settings = { ...file.settings, extra: true };
    writeWorkflowRunFile(runsRootAbs(), file);
    gitIn('commit', '-q', '-am', 'edit of the run file');
    await expect(startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps())).rejects.toMatchObject({ code: 'WORKFLOW_HEAD_MOVED' });
  });
});

describe('the Remote Run records directory (M66 0funew1v)', () => {
  it('[section:0funew1v] lies outside the cleanliness check and the commit scope of a whole-tree workflow', async () => {
    const record = path.join(homeRunsDir(repo), 'run-2', 'record.json');
    fs.mkdirSync(path.dirname(record), { recursive: true });
    fs.writeFileSync(record, '{}\n');
    // A dirty record enters no commit of the run (2.1.121: the start checks no cleanliness at all).
    const started = await startWorkflowRun(project(), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps());
    await started.run;
    // No commit of the run took the record.
    const touched = gitIn('log', '--format=', '--name-only', 'HEAD').split('\n').filter(Boolean);
    expect(touched.some((p) => p.startsWith('.claude4spec/runs/'))).toBe(false);
    expect(gitIn('status', '--porcelain', '--untracked-files=all', '--', '.claude4spec/runs').trim()).toBe('?? .claude4spec/runs/run-2/record.json');
  });
});
