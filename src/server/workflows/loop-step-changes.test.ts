/**
 * 2.1.129 — M66 (Workflow Runs), `g7e2ozoz`: the loop never makes a commit of
 * a `commit` node that changes only the run file. A `commit` node with no file
 * a context agent changed since the run's previous commit makes no commit and
 * leaves through its port `empty`: without an edge that is `waiting:
 * no-changes`; with an edge (`brief-implementation`: `unitCommit`/`empty` →
 * `unitGateOn`) the run goes on with no commit and no `waiting`; in a `loop`
 * whose `empty` starts the next pass, the limit of passes gives `waiting:
 * max-rounds`. A step with a real change is committed.
 *
 * 2.1.121 (M66 `g7e2ozoz`, `vhzwphy5`): the commit carries the files changed
 * since the run's previous commit — the tree's difference against the run
 * file's `treeSnapshot` — in any project of the repository, and the run file
 * without its snapshot; a file changed before the run that no agent changed,
 * an ignored file and the Remote Run records directory stay out of it.
 *
 * 2.1.129 (M66 `surkms5e`): a plain resume of an interrupted run on the same
 * machine compares the tree with the snapshot taken before the interrupted
 * `context-agent` instance: unchanged, the instance starts anew in a fresh
 * sub-thread; changed, the run waits `unclear-state` naming those files, and
 * the answer starts the instance anew on them.
 *
 * The loop runs for real over a temporary code repository with real git; the
 * agent turn is a stub.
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
import { projectlessGit } from '../services/git.js';
import { STOP_INTERRUPTED, STOP_WAITING, TRAILER_STEP, TRAILER_STOP, TRAILER_WORKFLOW_RUN } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { PARTIAL_WORK_SENTENCE, startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { runDiff } from './run-diff.js';
import { readWorkflowRunFile, writeWorkflowRunFile } from './run-file.js';
import { changedPaths } from './run-git.js';
import { requestLoopRunStop, resetLoopLocksForTests, workflowRunState } from './run-state.js';
import type { WorkflowStartProject } from './start.js';
import { testWorkflowDescription, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const RUN_FILE = `${RUNS_DIR}/${RUN_ID}.json`;
const INPUT = { kind: 'briefs', projectId: 'app-spec', path: `${RUN_ID}.md` };
const ANSWER = 'Take the tree as it is.';
const BUILDER_S1 = 'steps[0]/builder';
const SAVE_S1 = 'steps[0]/save';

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
  roles: [role('planner', 'planning')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: 'demo.gates' },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step s1', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

const agent = (prompt: string, properties: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
  type: 'context-agent',
  contextType: 'chat',
  prompt,
  result: { type: 'object', properties },
  ...over,
});

/**
 * The planner (plan mode) lists the steps; every step is the builder and its
 * commit, then — with `gates: step` — a gate. `emptyPasses`: the commit's port
 * `empty` leads on to the gate, as `unitCommit` of `brief-implementation`.
 */
function stepsDescription(emptyPasses = false, opts: { saveExceptKinds?: string[]; wrapExceptKinds?: string[] } = {}): Record<string, unknown> {
  return testWorkflowDescription(DECL, {
    settings: { gates: { type: 'string', default: 'none', enum: ['none', 'step'] } },
    entry: 'planner',
    nodes: {
      planner: agent('Plan {{input.artifact}}.', { steps: { type: 'array', items: { type: 'string' } } }, { planMode: true }),
      steps: {
        type: 'forEach',
        items: 'nodes.planner.steps',
        as: 'step',
        body: {
          entry: 'builder',
          nodes: {
            builder: agent('Build {{step}}.'),
            save: { type: 'commit', subject: 'step {{step}}', ...(opts.saveExceptKinds ? { exceptKinds: opts.saveExceptKinds } : {}) },
            gateOn: { type: 'branch', predicate: { path: 'settings.gates', equals: 'step' } },
            gate: { type: 'wait', reason: 'step-gate', gate: true, question: 'Step `{{step}}` done. Go on?' },
          },
          edges: [
            { from: 'builder', port: 'next', to: 'save' },
            { from: 'save', port: 'next', to: 'gateOn' },
            ...(emptyPasses ? [{ from: 'save', port: 'empty', to: 'gateOn' }] : []),
            { from: 'gateOn', port: 'true', to: 'gate' },
          ],
        },
      },
      ...(opts.wrapExceptKinds ? { wrap: { type: 'commit', subject: 'wrap up', exceptKinds: opts.wrapExceptKinds } } : {}),
      done: { type: 'end' },
    },
    edges: [
      { from: 'planner', port: 'next', to: 'steps' },
      ...(opts.wrapExceptKinds
        ? [
            { from: 'steps', port: 'next', to: 'wrap' },
            { from: 'wrap', port: 'next', to: 'done' },
            { from: 'wrap', port: 'empty', to: 'done' },
          ]
        : [{ from: 'steps', port: 'next', to: 'done' }]),
    ],
  });
}

/** One step whose builder and commit run in a `loop` of at most `max` repeats; `empty` starts the next pass. */
function loopedDescription(max: number): Record<string, unknown> {
  return testWorkflowDescription(DECL, {
    entry: 'planner',
    nodes: {
      planner: agent('Plan {{input.artifact}}.', { steps: { type: 'array', items: { type: 'string' } } }, { planMode: true }),
      steps: {
        type: 'forEach',
        items: 'nodes.planner.steps',
        as: 'step',
        body: {
          entry: 'rounds',
          nodes: {
            rounds: {
              type: 'loop',
              max,
              body: {
                entry: 'builder',
                nodes: { builder: agent('Build {{step}}, pass {{loop.round}}.'), save: { type: 'commit', subject: 'step {{step}}' } },
                edges: [
                  { from: 'builder', port: 'next', to: 'save' },
                  { from: 'save', port: 'next', to: '@break' },
                  { from: 'save', port: 'empty', to: '@continue' },
                ],
              },
            },
          },
        },
      },
      done: { type: 'end' },
    },
    edges: [
      { from: 'planner', port: 'next', to: 'steps' },
      { from: 'steps', port: 'next', to: 'done' },
    ],
  });
}

let codeRepo: string;
let chatDb: Database.Database;
let chat: ChatService;
/** The node of every turn, in order. */
let turns: string[];
let plannedSteps: string[];
/** What the builder of an instance path does in its turn; absent — it changes nothing and finishes. */
let builderTurn: Record<string, (input: OpenThreadAndRunTurnInput) => 'fail' | 'finish' | 'no-result'>;

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: codeRepo, encoding: 'utf8' });
}

function runsRootAbs() {
  return { rootId: 'workflow-runs', dir: path.join(codeRepo, RUNS_DIR) };
}

function project(description: Record<string, unknown> = stepsDescription(), over: Partial<WorkflowStartProject> = {}): WorkflowStartProject {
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
    ...over,
  };
}

/** Real git (no `git` stub): the commit of the step is made, or not, in the temporary repository. */
function deps(over: Partial<WorkflowLoopDeps> = {}): WorkflowLoopDeps {
  const results = new PendingWorkflowResults();
  return {
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: {
      findByRunPath: (runPath) => chat.findWorkflowThreadByRunPath(runPath),
      create: (input) => createWorkflowThread(chat, input),
      markSettled: () => {},
    },
    runTurn: async (input): Promise<OpenThreadAndRunTurnResult> => {
      const pin = 'workflowStepPin' in input.thread ? input.thread.workflowStepPin : null;
      if (!pin) throw new Error('no nudge is expected here');
      turns.push(pin.node);
      const threadId = `sub-${turns.length}`;
      const submit = (result: Record<string, unknown>) =>
        results.submit(threadId, { node: pin.node, path: pin.path, status: 'finished', result: { status: 'finished', ...result } });
      if (pin.node === 'planner') {
        submit({ steps: plannedSteps });
      } else {
        const action = builderTurn[pin.path]?.(input) ?? 'finish';
        if (action === 'fail') throw new Error('stub turn: the run stops here');
        if (action === 'finish') submit({});
      }
      return { threadId, outcome: { status: 'completed' } };
    },
    ...over,
  };
}

const startNew = (
  description?: Record<string, unknown>,
  settings: Record<string, unknown> = {},
  over: Partial<WorkflowStartProject> = {},
  depsOver: Partial<WorkflowLoopDeps> = {},
) => startWorkflowRun(project(description, over), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT, settings }, deps(depsOver));
const resume = (answer?: string, description?: Record<string, unknown>, over: Partial<WorkflowStartProject> = {}) =>
  startWorkflowRun(project(description, over), { kind: 'resume', id: RUN_ID, ...(answer !== undefined ? { answer } : {}) }, deps());

const write = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(codeRepo, rel)), { recursive: true });
  fs.writeFileSync(path.join(codeRepo, rel), text);
};

function commitCount(): number {
  return Number(gitIn('rev-list', '--count', 'HEAD').trim());
}

/** The commits whose `C4s-Step` is the instance `at`, newest first; without `stops`, no stop commit (trailer `C4s-Stop`). */
function commitsOf(at: string, stops = false): string[] {
  const out: string[] = [];
  for (const sha of gitIn('log', '--format=%H').trim().split('\n')) {
    const lines = gitIn('log', '-1', '--format=%B', sha).split('\n').map((l) => l.trim());
    if (!stops && lines.some((l) => l.startsWith(`${TRAILER_STOP}:`))) continue;
    if (lines.some((l) => l === `${TRAILER_STEP}: ${at}`)) out.push(sha);
  }
  return out;
}

function filesOf(sha: string): string[] {
  return gitIn('show', '--name-only', '--format=', sha).split('\n').filter(Boolean).sort();
}

/**
 * 2.1.176 (M66 `g7e2ozoz`): the newest commit is the stop commit of a `waiting` of the run —
 * subject `Zatrzymanie: <reason> w <at>`, trailers `C4s-Step: <at>` and `C4s-Stop: waiting`,
 * here the run file alone — with `reason` in its file.
 */
function expectWaitingStopCommit(reason: string, at: string): void {
  const message = gitIn('log', '-1', '--format=%B');
  expect(message.split('\n')[0]).toBe(`Zatrzymanie: ${reason} w ${at}`);
  expect(message).toContain(`${TRAILER_WORKFLOW_RUN}: ${RUN_ID}`);
  expect(message).toContain(`${TRAILER_STEP}: ${at}`);
  expect(message).toContain(`${TRAILER_STOP}: ${STOP_WAITING}`);
  expect(filesOf('HEAD')).toEqual([RUN_FILE]);
  const committed = JSON.parse(gitIn('show', `HEAD:${RUN_FILE}`)) as { waiting: { reason: string } | null };
  expect(committed.waiting?.reason).toBe(reason);
}

/**
 * A run interrupted in the builder of `s1`: the person stopped it during the
 * turn, which left `left` in the tree and no result. The snapshot before the
 * instance stays in the working layer of the run file.
 */
async function interruptedInBuilder(
  left: Record<string, string> = {},
  description?: Record<string, unknown>,
  over: Partial<WorkflowStartProject> = {},
  depsOver: Partial<WorkflowLoopDeps> = {},
): Promise<void> {
  builderTurn[BUILDER_S1] = () => {
    for (const [rel, text] of Object.entries(left)) write(rel, text);
    requestLoopRunStop(codeRepo, RUN_ID);
    return 'no-result';
  };
  const started = await startNew(description, {}, over, depsOver);
  await expect(started.run).resolves.toMatchObject({ state: 'interrupted', stopped: 'stop' });
  // From here on the builder's turn fails: the run stops `interrupted` once it is ordered.
  builderTurn[BUILDER_S1] = () => 'fail';
  turns = [];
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
  turns = [];
  plannedSteps = ['s1'];
  builderTurn = {};
});

afterEach(() => {
  resetLoopLocksForTests();
  chatDb.close();
  fs.rmSync(codeRepo, { recursive: true, force: true });
});

describe('a commit node needs a change outside the run file (M66 g7e2ozoz)', () => {
  it('[section:g7e2ozoz] [ac:ac-commit-zatrzymania-przy-drzewie-bez-z] [ac:ac-commit-zatrzymania-przy-waiting-niesi] a builder that changed no file gives no commit of `save`: the port `empty` without an edge is `waiting: no-changes`', async () => {
    const head = gitIn('rev-parse', 'HEAD').trim();
    const count = commitCount();
    const started = await startNew();
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'no-changes' });
    // No commit of the node: only the stop commit (2.1.176), with the run file alone — the tree has no change.
    expect(gitIn('rev-parse', 'HEAD~1').trim()).toBe(head);
    expect(commitCount()).toBe(count + 1);
    expectWaitingStopCommit('no-changes', SAVE_S1);
    expect(commitsOf(SAVE_S1)).toEqual([]);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.waiting).toMatchObject({ reason: 'no-changes', at: SAVE_S1 });
    expect(file.nodes[SAVE_S1]?.status).toBe('running');
    expect(turns).toEqual(['planner', 'builder']);
  });

  it('[section:k9w6q5f0] in a loop whose `empty` starts the next pass, the limit of passes gives `waiting: max-rounds` with no commit', async () => {
    const description = loopedDescription(1);
    const count = commitCount();
    const started = await startNew(description);
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'max-rounds' });
    // Two passes of the builder (the first and one repeat), no commit of the node.
    expect(turns).toEqual(['planner', 'builder', 'builder']);
    expect(commitCount()).toBe(count + 1);
    expectWaitingStopCommit('max-rounds', 'steps[0]/rounds');
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.waiting).toMatchObject({ reason: 'max-rounds', at: 'steps[0]/rounds' });
    expect(file.nodes['steps[0]/rounds']).toMatchObject({ status: 'running', round: 1, repeats: 1 });
  });

  it('[section:g7e2ozoz] a step with a real change is committed, and its gate follows', async () => {
    builderTurn[BUILDER_S1] = () => {
      write('src.ts', 'export {};\n');
      return 'finish';
    };
    const started = await startNew(undefined, { gates: 'step' });
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'step-gate' });
    const [sha] = commitsOf(SAVE_S1);
    expect(sha).toBeDefined();
    const message = gitIn('log', '-1', '--format=%B', sha!);
    expect(message).toContain(`${TRAILER_WORKFLOW_RUN}: ${RUN_ID}`);
    expect(message.split('\n')[0]).toBe('step s1');
    expect(filesOf(sha!)).toEqual([RUN_FILE, 'src.ts']);
    // The gate's `waiting` is committed after the step's commit.
    expect(gitIn('rev-parse', 'HEAD~1').trim()).toBe(sha);
    expectWaitingStopCommit('step-gate', 'steps[0]/gate');
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.nodes[SAVE_S1]?.status).toBe('done');
    expect(file.waiting).toMatchObject({ reason: 'step-gate', at: 'steps[0]/gate' });
  });
});

describe('the port `empty` of the step commit node leads on (M65 zz8f1kjj)', () => {
  it('[ac:ac-unit-przebiegu-brief-implementation-k] a step that changed nothing goes on to the next step: no commit, no `waiting`', async () => {
    plannedSteps = ['s1', 's2'];
    builderTurn['steps[1]/builder'] = () => 'fail';
    const count = commitCount();
    const started = await startNew(stepsDescription(true));
    // The next step's builder was ordered (and fails here).
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(turns).toEqual(['planner', 'builder', 'builder']);
    // No commit at all: neither a commit of s1's `save` nor a commit `waiting`.
    expect(commitCount()).toBe(count);
    expect(commitsOf(SAVE_S1)).toEqual([]);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.waiting).toBeNull();
    expect(file.nodes[SAVE_S1]?.status).toBe('done');
    expect(file.nodes['steps[1]/builder']?.status).toBe('running');
  });

  it('[ac:ac-unit-przebiegu-brief-implementation-k] the gate after an empty step still stands: `waiting: step-gate`, committed alone, the empty commit node kept as done', async () => {
    plannedSteps = ['s1', 's2'];
    const count = commitCount();
    const started = await startNew(stepsDescription(true), { gates: 'step' });
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'step-gate' });
    expect(turns).toEqual(['planner', 'builder']);
    expect(commitCount()).toBe(count + 1);
    expectWaitingStopCommit('step-gate', 'steps[0]/gate');
    expect(commitsOf(SAVE_S1)).toEqual([]);
    // The durable layer keeps the empty commit node done: it has no commit of its own by design.
    const committed = JSON.parse(gitIn('show', `HEAD:${RUN_FILE}`)) as { nodes: Record<string, { status: string }> };
    expect(committed.nodes[SAVE_S1]).toMatchObject({ status: 'done' });
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.waiting).toMatchObject({ reason: 'step-gate', at: 'steps[0]/gate' });
  });

  it('without the port `empty` leading on, the same step waits with `no-changes`', async () => {
    plannedSteps = ['s1', 's2'];
    const started = await startNew(stepsDescription(false));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'no-changes' });
    expect(turns).toEqual(['planner', 'builder']);
    expect(readWorkflowRunFile(runsRootAbs(), RUN_ID)!.nodes[SAVE_S1]?.status).toBe('running');
  });
});

describe('the commit of a commit node carries the files changed since the run\'s previous commit (M66 g7e2ozoz, vhzwphy5)', () => {
  /** The files of the commit of `save` of s1. */
  const saveFiles = () => {
    const [sha] = commitsOf(SAVE_S1);
    expect(sha).toBeDefined();
    return filesOf(sha!);
  };

  it('[section:g7e2ozoz] [ac:ac-commit-kroku-niesie-plik-zmieniony-w] a file changed before the run and left alone stays out; a file of another project changed in the turn goes in', async () => {
    write('other/before.md', 'changed before the run\n');
    builderTurn[BUILDER_S1] = () => {
      // The turn: a file of the run's project and a file of another project of the repository.
      write('src.ts', 'export {};\n');
      write('other/during.md', 'changed in the turn\n');
      return 'finish';
    };
    const started = await startNew();
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(saveFiles()).toEqual(['other/during.md', RUN_FILE, 'src.ts'].sort());
    // The file changed before the run is still uncommitted, untouched — the close commit did not take it either.
    expect(gitIn('status', '--porcelain', '--', 'other/before.md').trim()).not.toBe('');
  });

  it('a file changed before the run and changed again in the turn goes in', async () => {
    write('README.md', '# code, before\n');
    builderTurn[BUILDER_S1] = () => {
      write('README.md', '# code, in the turn\n');
      return 'finish';
    };
    const started = await startNew();
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(saveFiles()).toEqual(['README.md', RUN_FILE].sort());
  });

  it('a turn that changed nothing, with files changed before the run, counts as no change: no commit, `waiting: no-changes`', async () => {
    write('before.md', 'changed before the run\n');
    const count = commitCount();
    const started = await startNew();
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'no-changes' });
    expect(commitCount()).toBe(count + 1);
    expectWaitingStopCommit('no-changes', SAVE_S1);
  });

  it('[ac:ac-przy-zakresie-commitu-cale-drzewo-bez] an ignored file changed in the turn stays out of the commit', async () => {
    write('.gitignore', 'dist/\n');
    gitIn('add', '.gitignore');
    gitIn('commit', '-q', '-m', 'ignore dist');
    builderTurn[BUILDER_S1] = () => {
      write('dist/out.js', 'built\n');
      write('src.ts', 'export {};\n');
      return 'finish';
    };
    const started = await startNew();
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(saveFiles()).toEqual([RUN_FILE, 'src.ts'].sort());
  });

  it('[ac:ac-plik-w-katalogu-rekordow-remote-runow] a file of the Remote Run records directory changed in the turn stays out of the commit', async () => {
    builderTurn[BUILDER_S1] = () => {
      write('records/run-1/record.json', '{}\n');
      write('src.ts', 'export {};\n');
      return 'finish';
    };
    const started = await startNew(undefined, {}, { remoteRunRecordsDir: () => path.join(codeRepo, 'records') });
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(saveFiles()).toEqual([RUN_FILE, 'src.ts'].sort());
    expect(gitIn('status', '--porcelain', '--', 'records').trim()).not.toBe('');
  });

  it('the snapshot is working layer only: the committed run file has none, and the closed run keeps none', async () => {
    builderTurn[BUILDER_S1] = () => {
      write('src.ts', 'export {};\n');
      return 'finish';
    };
    const started = await startNew();
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const [sha] = commitsOf(SAVE_S1);
    const committed = JSON.parse(gitIn('show', `${sha}:${RUN_FILE}`)) as Record<string, unknown>;
    expect('treeSnapshot' in committed).toBe(false);
    expect('instanceSnapshot' in committed).toBe(false);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.treeSnapshot ?? null).toBeNull();
    expect(file.instanceSnapshot ?? null).toBeNull();
  });

  it('[ac:ac-commit-kroku-nie-zmienia-refa-biezace] the commit moves the current branch only locally: nothing is pushed', async () => {
    const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-step-changes-remote-'));
    try {
      execFileSync('git', ['init', '-q', '--bare'], { cwd: remote });
      gitIn('remote', 'add', 'origin', remote);
      const branch = gitIn('rev-parse', '--abbrev-ref', 'HEAD').trim();
      gitIn('push', '-q', 'origin', branch);
      const upstream = execFileSync('git', ['rev-parse', branch], { cwd: remote, encoding: 'utf8' }).trim();
      builderTurn[BUILDER_S1] = () => {
        write('src.ts', 'export {};\n');
        return 'finish';
      };
      const started = await startNew();
      await expect(started.run).resolves.toEqual({ state: 'done' });
      expect(commitsOf(SAVE_S1)).toHaveLength(1);
      expect(execFileSync('git', ['rev-parse', branch], { cwd: remote, encoding: 'utf8' }).trim()).toBe(upstream);
    } finally {
      fs.rmSync(remote, { recursive: true, force: true });
    }
  });
});

describe('a resume of an interrupted run on the same machine (M66 surkms5e)', () => {
  it('[ac:ac-wznowienie-przebiegu-interrupted-na-t-2] on a tree unchanged since its snapshot the interrupted instance starts anew in a fresh sub-thread', async () => {
    await interruptedInBuilder();
    const started = await resume();
    // The builder's turn is ordered again (and fails here).
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(turns).toEqual(['builder']);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.nodes[BUILDER_S1]).toMatchObject({ status: 'running', attempt: 2 });
    expect(file.nodes[BUILDER_S1]!.result).toBeUndefined();
    expect(file.waiting).toBeNull();
  });

  it('[ac:ac-wznowienie-przebiegu-interrupted-na-t] [ac:ac-krok-przerwanego-przebiegu-powtarza-s] [ac:ac-commit-zatrzymania-przy-waiting-uncle] with a changed file and no snapshot (a run file without its working layer\'s snapshots) the run waits `unclear-state`; after the answer the instance starts anew on those changes', async () => {
    await interruptedInBuilder();
    const working = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    working.treeSnapshot = null;
    working.instanceSnapshot = null;
    writeWorkflowRunFile(runsRootAbs(), working);
    const count = commitCount();
    write('src.ts', 'export {};\n');
    const started = await resume();
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    expect(turns).toEqual([]);
    // Only the stop commit of `unclear-state` (2.1.176), the run file alone: the changes in the tree stay out of it.
    expect(commitCount()).toBe(count + 1);
    expectWaitingStopCommit('unclear-state', BUILDER_S1);
    expect(gitIn('status', '--porcelain', '--', 'src.ts').trim()).not.toBe('');
    let file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.waiting).toMatchObject({ reason: 'unclear-state', at: BUILDER_S1 });
    expect(file.waiting!.question).toContain('src.ts');
    // The answer takes the tree as expected and the instance repeats: the builder's turn is
    // ordered (and fails here).
    const answered = await resume(ANSWER);
    await expect(answered.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(turns).toEqual(['builder']);
    expect(commitCount()).toBe(count + 1);
    file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.nodes[BUILDER_S1]?.status).toBe('running');
    expect(file.waiting).toBeNull();
    expect(file.decisions).toEqual([expect.objectContaining({ reason: 'unclear-state', answer: ANSWER, at: BUILDER_S1 })]);
    // The engine undid nothing in the tree.
    expect(fs.existsSync(path.join(codeRepo, 'src.ts'))).toBe(true);
  });

  it('[ac:ac-wznowienie-przebiegu-interrupted-na-t-2] files changed before the instance\'s snapshot and left as they were do not stop the restart — the instance starts anew in a fresh sub-thread', async () => {
    write('other/before.md', 'changed before the run\n');
    write('README.md', '# code, before the run\n');
    await interruptedInBuilder();
    const before = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(Object.keys(before.instanceSnapshot?.files ?? {}).sort()).toEqual(['README.md', 'other/before.md']);
    const started = await resume();
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(turns).toEqual(['builder']);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.waiting).toBeNull();
    // The restarted instance keeps the snapshot of the run's last commit it was interrupted with.
    expect(file.treeSnapshot).toEqual(before.treeSnapshot);
  });

  it('[ac:ac-wznowienie-przebiegu-interrupted-na-t] [ac:ac-wznowienie-z-plikiem-zmienionym-po-co] files changed after the stop commit give `waiting: unclear-state` naming only them; after the answer the instance repeats with the same snapshot', async () => {
    write('before.md', 'changed before the run\n');
    // What the interrupted builder left in the tree goes into the stop commit.
    await interruptedInBuilder({ 'src.ts': 'export {};\n' });
    expect(filesOf('HEAD')).toEqual([RUN_FILE, 'src.ts'].sort());
    // A change after the stop commit.
    write('late.ts', 'export const late = 1;\n');
    const snapshot = readWorkflowRunFile(runsRootAbs(), RUN_ID)!.treeSnapshot;
    const count = commitCount();
    const started = await resume();
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    expect(turns).toEqual([]);
    expect(commitCount()).toBe(count + 1);
    expectWaitingStopCommit('unclear-state', BUILDER_S1);
    let file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.waiting?.question).toContain('late.ts');
    expect(file.waiting?.question).not.toContain('src.ts');
    expect(file.waiting?.question).not.toContain('before.md');
    // The answer takes the tree as expected: the instance repeats, the snapshot of the run's last
    // commit unchanged, so the next commit carries the files changed since that same snapshot.
    const answered = await resume(ANSWER);
    await expect(answered.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(turns).toEqual(['builder']);
    file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.nodes[BUILDER_S1]?.status).toBe('running');
    expect(file.treeSnapshot).toEqual(snapshot);
  });
});

describe('the stop commit of an exit at a checkpoint (M66 g7e2ozoz, vig1wpm2, 4933sord)', () => {
  const RELEASES = { id: 'releases', kind: 'releases', dir: 'releases' };
  /** The project with a root of the kind `releases` besides the runs root. */
  const withReleases = (): Partial<WorkflowStartProject> => {
    const all = [{ id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR }, RELEASES];
    return {
      roots: {
        byKind: (kind: string) => all.filter((r) => r.kind === kind),
        list: () => all,
      } as unknown as WorkflowStartProject['roots'],
    };
  };

  it('[ac:ac-commit-zatrzymania-przy-interrupted-n] [ac:ac-commit-zatrzymania-niesie-trailer-c4s] [ac:ac-temat-commitu-zatrzymania-nie-zaczyna] [ac:ac-stan-interrupted-po-stop-workflow-jes] a stop carries the file the interrupted turn changed; the run reads `interrupted` only after that commit', async () => {
    const states: string[] = [];
    const git = {
      changedPaths,
      commitPaths: async (root: string, opts: Parameters<typeof projectlessGit.commitPaths>[1]) => {
        if (opts.trailers?.[TRAILER_STOP]) states.push(workflowRunState(readWorkflowRunFile(runsRootAbs(), RUN_ID)!, codeRepo));
        return projectlessGit.commitPaths(root, opts);
      },
    } as NonNullable<WorkflowLoopDeps['git']>;
    await interruptedInBuilder({ 'src.ts': 'export {};\n' }, undefined, {}, { git });
    // During the stop commit the run still reads `running`; after it, `interrupted`.
    expect(states).toEqual(['running']);
    expect(workflowRunState(readWorkflowRunFile(runsRootAbs(), RUN_ID)!, codeRepo)).toBe('interrupted');

    const message = gitIn('log', '-1', '--format=%B');
    const subject = message.split('\n')[0]!;
    expect(subject).toBe(`Zatrzymanie: stop w ${BUILDER_S1}`);
    expect(subject).not.toMatch(/^run /);
    expect(message).toContain(`${TRAILER_STOP}: ${STOP_INTERRUPTED}`);
    expect(message).toContain(`${TRAILER_STEP}: ${BUILDER_S1}`);
    expect(message).toContain(`${TRAILER_WORKFLOW_RUN}: ${RUN_ID}`);
    expect(filesOf('HEAD')).toEqual([RUN_FILE, 'src.ts'].sort());
    expect(gitIn('status', '--porcelain', '--', 'src.ts').trim()).toBe('');
  });

  it('[ac:ac-commit-zatrzymania-nie-niesie-plikow] leaves out the files of a root of a kind in `exceptKinds` of the description: they stay in the tree', async () => {
    await interruptedInBuilder(
      { 'src.ts': 'export {};\n', 'releases/1.json': '{}\n' },
      stepsDescription(false, { saveExceptKinds: ['releases'] }),
      withReleases(),
    );
    expect(gitIn('log', '-1', '--format=%B')).toContain(`${TRAILER_STOP}: ${STOP_INTERRUPTED}`);
    expect(filesOf('HEAD')).toEqual([RUN_FILE, 'src.ts'].sort());
    expect(gitIn('status', '--porcelain', '--', 'releases').trim()).not.toBe('');
  });

  it('[section:vhzwphy5] a file a stop commit left out by the union of `exceptKinds` still goes into a later commit node that does not except its root', async () => {
    const description = stepsDescription(false, { wrapExceptKinds: ['releases'] });
    await interruptedInBuilder({ 'src.ts': 'export {};\n', 'releases/1.json': '{}\n' }, description, withReleases());
    expect(filesOf('HEAD')).toEqual([RUN_FILE, 'src.ts'].sort());
    // The repeated builder changes nothing more and finishes.
    delete builderTurn[BUILDER_S1];
    const resumed = await resume(undefined, description, withReleases());
    await expect(resumed.run).resolves.toEqual({ state: 'done' });
    const [sha] = commitsOf(SAVE_S1);
    expect(sha).toBeDefined();
    expect(filesOf(sha!)).toContain('releases/1.json');
  });

  it('[ac:ac-wznowienie-przebiegu-interrupted-na-t-2] a resume after the stop commit with no file changed since starts the instance anew in a fresh sub-thread, told the tree holds its partial work', async () => {
    await interruptedInBuilder({ 'src.ts': 'export {};\n' });
    const prompts: string[] = [];
    builderTurn[BUILDER_S1] = (input) => {
      prompts.push(input.prompt);
      return 'fail';
    };
    const started = await resume();
    await expect(started.run).resolves.toMatchObject({ state: 'interrupted' });
    expect(turns).toEqual(['builder']);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.waiting).toBeNull();
    expect(file.nodes[BUILDER_S1]).toMatchObject({ status: 'running', attempt: 2 });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(PARTIAL_WORK_SENTENCE);
  });

  it('[ac:ac-wezel-commit-po-wznowieniu-wychodzi-p] [ac:ac-tresc-commitu-wezla-commit-po-wznowie] after a resume the commit node leaves through `next` on the stop commit\'s work alone, its body carrying the check lines of the stop commit', async () => {
    await interruptedInBuilder({ 'src.ts': 'export {};\n' });
    // The stop commit carries the result line of a check made before the stop.
    const parts = gitIn('log', '-1', '--format=%B').trimEnd().split('\n\n');
    const trailers = parts.pop()!;
    gitIn('commit', '--amend', '-q', '-m', [...parts, 'Checks:\n- npm test: passed', trailers].join('\n\n'));
    expect(gitIn('log', '-1', '--format=%B')).toContain(`${TRAILER_STOP}: ${STOP_INTERRUPTED}`);
    // The repeated builder changes nothing more and finishes.
    delete builderTurn[BUILDER_S1];
    const resumed = await resume();
    await expect(resumed.run).resolves.toEqual({ state: 'done' });
    const saves = commitsOf(SAVE_S1);
    expect(saves).toHaveLength(1);
    expect(gitIn('log', '-1', '--format=%B', saves[0]!)).toContain('- npm test: passed');
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.nodes[SAVE_S1]?.status).toBe('done');
  });

  it('[ac:ac-get-run-diff-ze-scope-instancji-pokaz] `get_run_diff` with the instance\'s scope shows the file of its stop commit', async () => {
    await interruptedInBuilder({ 'src.ts': 'export {};\n' });
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    for (const scope of [BUILDER_S1, 'steps[0]']) {
      const diff = await runDiff({ repoRoot: codeRepo, runsRoot: runsRootAbs(), file, include: ['.'], scope, currentPath: file.cursor, stat: true });
      expect(diff.files.map((f) => f.path)).toContain('src.ts');
      expect(diff.files.map((f) => f.path)).not.toContain(RUN_FILE);
    }
  });
});
