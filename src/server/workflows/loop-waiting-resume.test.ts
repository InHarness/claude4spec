/**
 * 2.1.116 — M66 (Workflow Runs): the waiting and the resume of a run.
 *
 *  - `g7e2ozoz`: every `waiting` is committed right after it is written, in
 *    the stop commit (2.1.176) — the run file in its durable layer with
 *    `waiting` and `decisions` and the files the agents changed, trailers
 *    `C4s-Step: <at>` and `C4s-Stop: waiting` (a run's history before 2.1.176
 *    still holds the commit `C4s-Step: waiting`, read as one without work);
 *  - `1pt9rpzs`, `2cfcivj6`: a resume on another machine (a fresh clone, the
 *    next Remote Run) starts from the run's last commit and repeats from its
 *    start the iteration of the container the waiting instance lies in, in a
 *    fresh sub-thread, with the answer as its instruction, at every reason;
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
import { STEP_START, STEP_WAITING, STOP_WAITING, TRAILER_STEP, TRAILER_STOP, TRAILER_WORKFLOW_RUN, type WorkflowRunFile } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { newWorkflowRunFile, readWorkflowRunFile, writeWorkflowRunFile } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import { WorkflowStartRefusalError, type WorkflowStartProject } from './start.js';
import { TEST_WORKFLOW_RELEASE, TEST_WORKFLOW_RELEASE_SHA, testWorkflowDescription, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const RUN_FILE = `${RUNS_DIR}/${RUN_ID}.json`;
const INPUT = { kind: 'briefs', projectId: 'app-spec', path: `${RUN_ID}.md` };
const ANSWER = 'Split the step in two and go on.';
/** The instance paths of the description below. */
const BUILDER_AT = 'steps[0]/rounds[0]/builder';
const ROUNDS_AT = 'steps[0]/rounds';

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
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

const agent = (prompt: string, properties: Record<string, unknown> = {}) => ({ type: 'context-agent', contextType: 'chat', prompt, result: { type: 'object', properties } });

/**
 * The planner lists the steps and its plan is committed; each step runs the
 * builder in a loop of rounds, then the step's commit.
 */
const DESCRIPTION = testWorkflowDescription(DECL, {
  entry: 'planner',
  nodes: {
    planner: agent('Plan the brief.', { steps: { type: 'array', items: { type: 'string' } } }),
    planCommit: { type: 'commit', subject: 'Plan of {{run.id}}' },
    steps: {
      type: 'forEach',
      items: 'nodes.planner.steps',
      as: 'step',
      body: {
        entry: 'rounds',
        nodes: {
          rounds: { type: 'loop', max: 2, body: { entry: 'builder', nodes: { builder: agent('Build {{step}}.') }, edges: [{ from: 'builder', port: 'next', to: '@break' }] } },
          save: { type: 'commit', subject: 'step {{step}}' },
        },
        edges: [{ from: 'rounds', port: 'next', to: 'save' }],
      },
    },
    done: { type: 'end' },
  },
  edges: [
    { from: 'planner', port: 'next', to: 'planCommit' },
    { from: 'planCommit', port: 'next', to: 'steps' },
    { from: 'planCommit', port: 'empty', to: 'steps' },
    { from: 'steps', port: 'next', to: 'done' },
  ],
});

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
    workflowSource: testWorkflowSource([DECL], { [DECL.workflow.name]: DESCRIPTION }),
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
      markSettled: () => {},
    },
    runTurn: async (input) => {
      turns.push(input);
      if (turn) return turn(input);
      throw new Error('stub turn: the run stops here');
    },
  };
}

/**
 * A planned run: the planner listed `s1` and `s2`, and its plan went in with
 * the commit `planCommit` together with the run file, whose cursor stands on
 * the `forEach` of the steps. With `waiting`, a commit `waiting` of the run
 * file follows, carrying that `waiting` at its instance — the history a run
 * that waited leaves for a fresh clone.
 */
function plannedRun(waiting?: WorkflowRunFile['waiting']): void {
  const file = newWorkflowRunFile({
    id: RUN_ID,
    workflowProject: DECL.workflow.name,
    source: { release: TEST_WORKFLOW_RELEASE, releaseSha: TEST_WORKFLOW_RELEASE_SHA },
    input: INPUT,
    createdBy: 'user',
    baseSha: gitIn('rev-parse', 'HEAD').trim(),
    settings: {},
  });
  file.nodes.planner = { status: 'done', result: { steps: ['s1', 's2'] } };
  file.nodes.planCommit = { status: 'done' };
  file.nodes.steps = { status: 'running', items: ['s1', 's2'] };
  file.cursor = 'steps';
  fs.writeFileSync(path.join(repo, 'plan.md'), '# plan\n');
  writeWorkflowRunFile(runsRootAbs(), file);
  gitIn('add', 'plan.md', RUNS_DIR);
  gitIn('commit', '-q', '-m', `Plan of ${RUN_ID}`, '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: planCommit`);
  if (!waiting) return;
  file.waiting = waiting;
  file.cursor = waiting.at;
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

describe('the stop commit of a `waiting` (M66 g7e2ozoz)', () => {
  it('[ac:ac-przebieg-ktory-zapisal-waiting-role-q] a run that wrote `waiting: role-question` has that `waiting` in the run file of its last commit', async () => {
    plannedRun();
    const started = await startWorkflowRun(
      project(),
      { kind: 'resume', id: RUN_ID },
      deps(async () => ({ threadId: 'sub-1', outcome: { status: 'completed' }, question: 'Which module owns the parser?' })),
    );
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'role-question' });

    // The last commit of the run is the stop commit: trailers, the run file alone (the turn changed no file).
    const message = gitIn('log', '-1', '--format=%B');
    expect(message.split('\n')[0]).toBe(`Zatrzymanie: role-question w ${BUILDER_AT}`);
    expect(message).toContain(`${TRAILER_WORKFLOW_RUN}: ${RUN_ID}`);
    expect(message).toContain(`${TRAILER_STEP}: ${BUILDER_AT}`);
    expect(message).toContain(`${TRAILER_STOP}: ${STOP_WAITING}`);
    expect(gitIn('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean)).toEqual([RUN_FILE]);

    // The committed file carries the `waiting`, in the durable layer: the instance in progress is not there.
    const committed = committedRunFile();
    expect(committed.waiting).toMatchObject({ reason: 'role-question', question: 'Which module owns the parser?', at: BUILDER_AT });
    expect(committed.nodes[BUILDER_AT]).toBeUndefined();
    expect(committed.nodes.steps).toEqual({ status: 'running', items: ['s1', 's2'] });
    // The working layer stays in the tree for a resume on this machine.
    const working = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(working.nodes[BUILDER_AT]?.status).toBe('running');
    expect(working.waiting?.reason).toBe('role-question');
  });

  it('[section:g7e2ozoz] [ac:ac-plik-zmieniony-w-turze-roli-oceniajac] the file the agent changed in its turn goes into the stop commit of its `waiting`', async () => {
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
    expect(gitIn('log', '-1', '--format=%B')).toContain(`${TRAILER_STOP}: ${STOP_WAITING}`);
    expect(gitIn('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort()).toEqual([RUN_FILE, 'src.ts'].sort());
    expect(gitIn('status', '--porcelain', '--', 'src.ts').trim()).toBe('');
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

  it('[ac:ac-wznowienie-z-odpowiedzia-przebiegu-cz] an answer to `unclear-state`, in a fresh clone with the run\'s last commit, restarts the iteration of the instance `at` with the answer as its instruction', async () => {
    plannedRun({ at: BUILDER_AT, since: new Date().toISOString(), reason: 'unclear-state', question: 'HEAD moved. Take it as expected?' });
    const clone = cloneOf();
    const cloneChat = newChat();
    const started = await startWorkflowRun(project(clone), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps(undefined, cloneChat));
    await started.run;
    // The iteration of `at` restarted: the builder's turn in a fresh sub-thread of step s1, the answer in its prompt.
    expect(turns.length).toBeGreaterThan(0);
    const first = turns[0]!;
    expect(first.thread).toMatchObject({ workflowStepPin: { runPath: `${RUN_ID}.json`, node: 'builder', path: BUILDER_AT } });
    expect(first.thread).not.toHaveProperty('threadId');
    expect(first.prompt).toContain(ANSWER);
    // The answer is a decision of the run.
    const file = readWorkflowRunFile(runsRootAbs(clone), RUN_ID)!;
    expect(file.decisions).toEqual([expect.objectContaining({ reason: 'unclear-state', answer: ANSWER, at: BUILDER_AT })]);
  });

  it('[section:2cfcivj6] an answer to `max-rounds` in a fresh clone restarts the iteration of the loop with the answer as its instruction, not as a finding', async () => {
    plannedRun({ at: ROUNDS_AT, since: new Date().toISOString(), reason: 'max-rounds', question: 'The limit of rounds is reached. How to go on?' });
    const clone = cloneOf();
    const started = await startWorkflowRun(project(clone), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps(undefined, newChat()));
    await started.run;
    expect(turns[0]!.thread).toMatchObject({ workflowStepPin: { node: 'builder', path: BUILDER_AT } });
    expect(turns[0]!.prompt).toContain(ANSWER);
    // The step's iteration starts from its beginning: the loop's first pass, with no finding.
    const file = readWorkflowRunFile(runsRootAbs(clone), RUN_ID)!;
    expect(file.nodes[ROUNDS_AT]).toMatchObject({ status: 'running', round: 0, repeats: 0 });
    expect(file.nodes[ROUNDS_AT]!.findings).toBeUndefined();
    expect(file.decisions).toEqual([expect.objectContaining({ reason: 'max-rounds', answer: ANSWER, at: ROUNDS_AT })]);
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
    // The node's precondition held too: the builder's turn was ordered.
    expect(turns).toHaveLength(1);
    expect(turns[0]!.thread).toMatchObject({ workflowStepPin: { node: 'builder', path: BUILDER_AT } });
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
    // The node's precondition held too: the builder's turn was ordered.
    expect(turns).toHaveLength(1);
  });

  it('[ac:ac-wznowienie-z-head-ktory-nad-ostatnim-4] a resume with HEAD whose commit above the run\'s last commit changes only a file the start commit brought in does not give `WORKFLOW_HEAD_MOVED`', async () => {
    // The start commit of the run: the project's uncommitted brief, before `baseSha`.
    fs.writeFileSync(path.join(repo, INPUT.path), '# brief\n');
    gitIn('add', INPUT.path);
    gitIn('commit', '-q', '-m', `Start of workflow run ${RUN_ID}`, '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: ${STEP_START}`);
    plannedRun();
    fs.writeFileSync(path.join(repo, INPUT.path), '# brief, edited after the start\n');
    gitIn('commit', '-q', '-am', 'edit of the brief');
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await started.run;
    expect(turns).toHaveLength(1);
  });

  it('[ac:ac-wznowienie-z-head-ktory-nad-ostatnim-2] a resume with HEAD that has, above the run\'s last commit, a commit changing a file the run committed earlier gives `409 WORKFLOW_HEAD_MOVED`', async () => {
    plannedRun();
    // A commit node's commit of the run: src.ts is a file of the run from here on.
    fs.writeFileSync(path.join(repo, 'src.ts'), 'export {};\n');
    gitIn('add', 'src.ts');
    gitIn('commit', '-q', '-m', 'step', '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: steps[0]/save`);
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

describe('the hooks of the dispatch index and answeredBy (M66 1o5r047d, 0inanmbo, 2cfcivj6)', () => {
  const WAITING = (): NonNullable<WorkflowRunFile['waiting']> => ({
    at: BUILDER_AT,
    since: new Date().toISOString(),
    reason: 'role-question',
    question: 'Which module owns the parser?',
  });

  it('[ac:ac-odpowiedz-na-waiting-trafia-do-decisi] [ac:ac-odpowiedz-na-waiting-dana-narzedziem] an answer with answeredBy agent lands in decisions as agent; onAdmitted comes after the answer is on disk, checkAdmitted before it', async () => {
    plannedRun(WAITING());
    const seen: string[] = [];
    const base = deps();
    const started = await startWorkflowRun(
      project(),
      { kind: 'resume', id: RUN_ID, answer: ANSWER, answeredBy: 'agent' },
      {
        ...base,
        checkAdmitted: ({ id, start }) => {
          seen.push(`check:${id}:${start}:${readWorkflowRunFile(runsRootAbs(), RUN_ID)!.decisions.length}`);
        },
        onAdmitted: ({ id, start }) => {
          seen.push(`admitted:${id}:${start}:${readWorkflowRunFile(runsRootAbs(), RUN_ID)!.decisions.length}:${turns.length}`);
        },
        onLeftRunning: ({ id, end }) => {
          seen.push(`left:${id}:${end.state}`);
        },
      },
    );
    await started.run;
    // The check before any write; the index write after the answer is on disk and before the first node.
    expect(seen).toEqual([`check:${RUN_ID}:answer:0`, `admitted:${RUN_ID}:answer:1:0`, `left:${RUN_ID}:interrupted`]);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.decisions).toEqual([expect.objectContaining({ reason: 'role-question', answer: ANSWER, answeredBy: 'agent' })]);
  });

  it('[ac:ac-wznowienie-z-answer-bez-answeredby-za] [section:2cfcivj6] an answer without answeredBy is a person\'s answer (user)', async () => {
    plannedRun(WAITING());
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
    await started.run;
    expect(readWorkflowRunFile(runsRootAbs(), RUN_ID)!.decisions).toEqual([expect.objectContaining({ answer: ANSWER, answeredBy: 'user' })]);
  });

  it('[entity:post-api-workflow-runs] answeredBy without answer is refused 400 INVALID_ARGS before any write', async () => {
    plannedRun(WAITING());
    let admitted = 0;
    const err = await startWorkflowRun(
      project(),
      { kind: 'resume', id: RUN_ID, answeredBy: 'agent' },
      { ...deps(), checkAdmitted: () => void (admitted += 1), onAdmitted: () => void (admitted += 1) },
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(WorkflowStartRefusalError);
    expect((err as WorkflowStartRefusalError).code).toBe('INVALID_ARGS');
    expect((err as WorkflowStartRefusalError).status).toBe(400);
    expect(admitted).toBe(0);
    expect(readWorkflowRunFile(runsRootAbs(), RUN_ID)!.decisions).toEqual([]);
  });

  it('[section:drq85i8v] a refusal of checkAdmitted ends the start with nothing written, the lock released and no onAdmitted', async () => {
    plannedRun(WAITING());
    let admitted = 0;
    await expect(
      startWorkflowRun(
        project(),
        { kind: 'resume', id: RUN_ID, answer: ANSWER, answeredBy: 'agent' },
        {
          ...deps(),
          checkAdmitted: () => {
            throw new WorkflowStartRefusalError('WORKFLOW_RUN_NOT_DISPATCHED', 409, 'not dispatched from here');
          },
          onAdmitted: () => void (admitted += 1),
        },
      ),
    ).rejects.toMatchObject({ code: 'WORKFLOW_RUN_NOT_DISPATCHED' });
    expect(admitted).toBe(0);
    expect(readWorkflowRunFile(runsRootAbs(), RUN_ID)!.decisions).toEqual([]);
    expect(turns).toEqual([]);
    // The lock is free: the next start is admitted.
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, answer: ANSWER }, deps());
    await started.run;
  });

  it('[section:1o5r047d] a start that fails after the admission (the description cannot be read) calls no onAdmitted', async () => {
    plannedRun();
    let admitted = 0;
    await expect(
      startWorkflowRun(
        project(),
        { kind: 'resume', id: RUN_ID },
        {
          ...deps(),
          describe: () => {
            throw new Error('description unreadable');
          },
          onAdmitted: () => void (admitted += 1),
        },
      ),
    ).rejects.toThrow('description unreadable');
    expect(admitted).toBe(0);
    expect(turns).toEqual([]);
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
