/**
 * 2.1.129 — M66 (Workflow Runs) `st109le9`, `qkwk4tui`, `2cfcivj6`, `g7e2ozoz`, as M65 `zz8f1kjj`
 * uses them in the graph of `brief-implementation`:
 *  - the auditor's commit (`auditCommit`) leaves through `empty` when the auditor changed no
 *    file — no commit, the run goes on;
 *  - the context agent that closes the work (the node `finalize`) runs after the verdict that
 *    lets it (`complete`), and its change enters the commit node after it (`closeCommit`,
 *    `Brief <path> implemented`); an operation it did not do is `waiting: no-changes`, whose
 *    answer runs it again in a fresh sub-thread;
 *  - the run ends with the `reason` of its `end` node (`incomplete`), and a rejected gate (a
 *    `wait` node with `gate: true`) ends it at the `end` node `stopped-at-gate`.
 *
 * The loop runs for real over a temporary code repository with real git and an in-memory thread
 * store; the agent turns are stubs.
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
import { TRAILER_DONE, TRAILER_STEP } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { gateAnswerPort, isGateRejection, startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { readWorkflowRunFile } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';
import { testWorkflowDescription, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const BRIEF = `${RUN_ID}.md`;
const INPUT = { kind: 'briefs', projectId: 'codebase-app', path: BRIEF };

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
let steps: string[];
let verdict: 'complete' | 'incomplete';
let finalizeMarks: boolean;

const marked = () => fs.readFileSync(path.join(codeRepo, BRIEF), 'utf8').includes('implemented: true');

/** The engine side of the test workflow: its name, input kind and commit repository. */
const DECL: WorkflowDeclaration = {
  workflow: { name: 'brief-flow', input: { kind: 'brief', project: 'current' }, commitRepository: 'code', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('planner', 'planning')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, subject: () => 'step', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => true, actions: [] },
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
 * The tail of `brief-implementation` in small: the planner lists the steps; every step is the
 * builder, its commit and — with `gates: step` — a gate whose `reject` ends the run; then the
 * auditor and its commit, the verdict, `finalize` and its commit `Brief <path> implemented`.
 */
const DESCRIPTION = testWorkflowDescription(DECL, {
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
          stepCommit: { type: 'commit', subject: 'step {{step}}' },
          gateOn: { type: 'branch', predicate: { path: 'settings.gates', equals: 'step' } },
          gate: { type: 'wait', reason: 'step-gate', gate: true, question: 'Step `{{step}}` committed. Go on?' },
          stepStop: { type: 'end', reason: 'stopped-at-gate' },
        },
        edges: [
          { from: 'builder', port: 'next', to: 'stepCommit' },
          { from: 'stepCommit', port: 'next', to: 'gateOn' },
          { from: 'gateOn', port: 'true', to: 'gate' },
          { from: 'gate', port: 'reject', to: 'stepStop' },
        ],
      },
    },
    auditor: agent('Audit run {{run.id}}.', { verdict: { type: 'string', enum: ['complete', 'incomplete'] }, findings: { type: 'array', items: { type: 'string' } } }),
    auditCommit: { type: 'commit', subject: 'Audit {{run.id}}' },
    complete: { type: 'branch', predicate: { path: 'nodes.auditor.verdict', equals: 'complete' } },
    finalize: agent('Call `mark_brief_implemented` for {{input.artifact}}.'),
    closeCommit: { type: 'commit', subject: 'Brief {{input.artifact}} implemented' },
    done: { type: 'end' },
    incomplete: { type: 'end', reason: 'incomplete' },
  },
  edges: [
    { from: 'planner', port: 'next', to: 'steps' },
    { from: 'steps', port: 'next', to: 'auditor' },
    { from: 'auditor', port: 'next', to: 'auditCommit' },
    { from: 'auditCommit', port: 'next', to: 'complete' },
    { from: 'auditCommit', port: 'empty', to: 'complete' },
    { from: 'complete', port: 'true', to: 'finalize' },
    { from: 'complete', port: 'false', to: 'incomplete' },
    { from: 'finalize', port: 'next', to: 'closeCommit' },
    { from: 'closeCommit', port: 'next', to: 'done' },
  ],
});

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
    workflowSource: testWorkflowSource([DECL], { [DECL.workflow.name]: DESCRIPTION }),
  };
}

function deps(): WorkflowLoopDeps {
  return {
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: {
      findByRunPath: (runPath) => chat.findWorkflowThreadByRunPath(runPath),
      create: (input) => createWorkflowThread(chat, input),
      markSettled: () => {},
    },
    runTurn: async (input) => {
      const pin = 'workflowStepPin' in input.thread ? input.thread.workflowStepPin : null;
      const name = pin?.node ?? 'nudge';
      turns.push(name);
      const threadId = `sub-${turns.length}`;
      const submit = (result: Record<string, unknown>) =>
        results.submit(threadId, { node: pin!.node, path: pin!.path, status: 'finished', result: { status: 'finished', ...result } });
      if (name === 'planner') {
        submit({ steps });
      } else if (name === 'builder') {
        fs.writeFileSync(path.join(codeRepo, `${pin!.path.replace(/\W+/g, '_')}.ts`), `export const turn = ${turns.length};\n`);
        submit({});
      } else if (name === 'auditor') {
        submit({ verdict, findings: verdict === 'complete' ? [] : ['the endpoint is missing'] });
      } else if (name === 'finalize') {
        if (finalizeMarks) fs.writeFileSync(path.join(codeRepo, BRIEF), '---\nimplemented: true\n---\n# Brief\n');
        submit({});
      }
      return { threadId, outcome: { status: 'completed' } };
    },
  };
}

const startNew = (settings: Record<string, unknown> = {}) =>
  startWorkflowRun(project(), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT, settings }, deps());
const resume = (answer?: string) => startWorkflowRun(project(), { kind: 'resume', id: RUN_ID, ...(answer !== undefined ? { answer } : {}) }, deps());
const subjects = () => gitIn('log', '--format=%s').trim().split('\n');
const commitOf = (grep: string) => gitIn('log', '--format=%H', `--grep=${grep}`).trim().split('\n')[0]!;
const filesOf = (sha: string) => gitIn('show', '--name-only', '--format=', sha).trim().split('\n').filter(Boolean);

beforeEach(() => {
  resetLoopLocksForTests();
  codeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-final-'));
  fs.mkdirSync(path.join(codeRepo, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(codeRepo, BRIEF), '---\nimplemented: false\n---\n# Brief\n');
  gitIn('add', BRIEF);
  gitIn('commit', '-q', '-m', 'initial');
  chatDb = new Database(':memory:');
  chatDb.pragma('foreign_keys = ON');
  runMigrations(chatDb);
  chat = new ChatService(chatDb);
  results = new PendingWorkflowResults();
  turns = [];
  steps = ['s1'];
  verdict = 'complete';
  finalizeMarks = true;
});

afterEach(() => {
  resetLoopLocksForTests();
  chatDb.close();
  fs.rmSync(codeRepo, { recursive: true, force: true });
});

describe('the auditor, the closing context agent and the end reason (M66 st109le9, M65 zz8f1kjj)', () => {
  it('[ac:ac-rola-sprawdzajaca-calosc-w-przebiegu] [ac:ac-flaga-implemented-postawiona-przez-au] complete: no audit commit without a change, then the agent finalize, its flag in the commit `Brief <path> implemented`', async () => {
    const started = await startNew();
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(turns).toEqual(['planner', 'builder', 'auditor', 'finalize']);

    // The auditor changed no file: `auditCommit` left through `empty`, with no commit.
    expect(subjects().slice(0, 3)).toEqual([`Close of workflow run ${RUN_ID}`, `Brief ${BRIEF} implemented`, 'step s1']);
    expect(gitIn('log', '--format=%H', `--grep=${TRAILER_STEP}: auditCommit`).trim()).toBe('');
    const implemented = commitOf(`${TRAILER_STEP}: closeCommit`);
    expect(filesOf(implemented)).toContain(BRIEF);
    expect(gitIn('show', `${implemented}:${BRIEF}`)).toContain('implemented: true');
    // The close commit carries the run file alone.
    expect(filesOf(commitOf(`${TRAILER_DONE}: true`))).toEqual([`${RUNS_DIR}/${RUN_ID}.json`]);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.done).toBe(true);
    expect(file.endReason ?? null).toBeNull();
  });

  // The engine's `end` reason on a small test graph; `brief-implementation` itself routes an
  // exhausted audit through `followUp` to `finalize` (brief-implementation-run.test.ts).
  it('[section:st109le9] incomplete in the test graph: no finalize, the brief stays pending, the run ends with the reason of its end node', async () => {
    verdict = 'incomplete';
    const started = await startNew();
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(turns).toEqual(['planner', 'builder', 'auditor']);
    expect(subjects()[0]).toBe(`Close of workflow run ${RUN_ID}`);
    expect(marked()).toBe(false);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.done).toBe(true);
    expect(file.endReason).toBe('incomplete');
    expect(JSON.parse(gitIn('show', `HEAD:${RUNS_DIR}/${RUN_ID}.json`)).endReason).toBe('incomplete');
  });

  it('[ac:ac-wezel-finalize-ktory-nie-oznaczyl-bri] a finalize that did not mark the brief is waiting: no-changes; the answer runs it again and the run closes', async () => {
    finalizeMarks = false;
    const first = await startNew();
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'no-changes' });
    expect(turns).toEqual(['planner', 'builder', 'auditor', 'finalize']);
    const waiting = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(waiting.done).toBe(false);
    expect(waiting.waiting).toMatchObject({ at: 'closeCommit', reason: 'no-changes' });

    // The auditor does not run again: only the last context agent before the commit repeats.
    finalizeMarks = true;
    const second = await resume('call mark_brief_implemented');
    await expect(second.run).resolves.toEqual({ state: 'done' });
    expect(turns).toEqual(['planner', 'builder', 'auditor', 'finalize', 'finalize']);
    expect(subjects()[1]).toBe(`Brief ${BRIEF} implemented`);
    expect(marked()).toBe(true);
  });

  it('[ac:ac-odrzucenie-bramki-przebiegu-brief-imp] [ac:ac-przy-implementation-gates-unit-przebi-2] [ac:ac-waiting-gate-jest-w-pliku-przebiegu-w] [ac:ac-reason-wezla-end-do-ktorego-doszedl-p] with step gates the run waits after each step\'s commit; a rejected gate ends the run done with endReason stopped-at-gate', async () => {
    steps = ['s1', 's2'];
    const first = await startNew({ gates: 'step' });
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'step-gate' });
    expect(turns).toEqual(['planner', 'builder']);
    // The gate comes after the step's commit.
    // 2.1.176 (M66 `g7e2ozoz`): the `waiting` is committed in a stop commit, its subject without the `run <id>: ` prefix.
    expect(subjects().slice(0, 2)).toEqual(['Zatrzymanie: step-gate w steps[0]/gate', 'step s1']);
    expect(gitIn('log', '-1', '--format=%B')).toContain('C4s-Stop: waiting');
    expect(gitIn('log', '-1', '--format=%B')).toContain('C4s-Step: steps[0]/gate');
    // M71 `qy96lq2n`: the `waiting` of the `wait` node — its own `reason` and its question — is in the run file of the stop commit.
    const committed = JSON.parse(gitIn('show', `HEAD:${RUNS_DIR}/${RUN_ID}.json`));
    expect(committed.waiting).toMatchObject({ reason: 'step-gate' });
    expect(committed.waiting.question).toContain('Step `s1` committed.');
    expect(committed.done).toBe(false);

    const second = await resume('Reject.');
    await expect(second.run).resolves.toEqual({ state: 'done' });
    expect(turns).toEqual(['planner', 'builder']);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.done).toBe(true);
    expect(file.endReason).toBe('stopped-at-gate');
    // The second step never started.
    expect(file.nodes['steps[0]/stepCommit']?.status).toBe('done');
    expect(file.nodes['steps[1]/builder']).toBeUndefined();
    expect(subjects()[0]).toBe(`Close of workflow run ${RUN_ID}`);
    expect(gitIn('log', '-1', '--format=%B')).toContain(`${TRAILER_DONE}: true`);
    // M71 `hekdhykx`: the `reason` of the `end` node is the `endReason` of the close commit's run file.
    expect(JSON.parse(gitIn('show', `HEAD:${RUNS_DIR}/${RUN_ID}.json`)).endReason).toBe('stopped-at-gate');
    expect(marked()).toBe(false);
  });

  it('[section:2cfcivj6] the first word of an answer picks the gate\'s port; an answer that is neither is no port', () => {
    for (const a of ['reject', 'Reject.', ' stop ', 'nie', 'odrzuć', 'Nie, zatrzymaj przebieg', 'no, stop here please']) {
      expect(gateAnswerPort(a)).toBe('reject');
      expect(isGateRejection(a)).toBe(true);
    }
    for (const a of ['approve', 'go on', 'yes', 'Tak, dalej', 'continue, but do not reject the next one']) expect(gateAnswerPort(a)).toBe('approve');
    for (const a of ['', 'M05 first', 'hmm, not sure']) expect(gateAnswerPort(a)).toBeNull();
  });

  it('[ac:ac-odrzucenie-bramki-przebiegu-brief-imp] the gate\'s question names both answers, and a refusal in a sentence ends the run', async () => {
    steps = ['s1', 's2'];
    const first = await startNew({ gates: 'step' });
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'step-gate' });
    const question = readWorkflowRunFile(runsRootAbs(), RUN_ID)!.waiting!.question;
    expect(question).toContain('Step `s1` committed.');
    expect(question).toContain('`approve`');
    expect(question).toContain('`reject`');

    const second = await resume('Nie, zatrzymaj przebieg');
    await expect(second.run).resolves.toEqual({ state: 'done' });
    expect(turns).toEqual(['planner', 'builder']);
    expect(readWorkflowRunFile(runsRootAbs(), RUN_ID)!.endReason).toBe('stopped-at-gate');
  });

  it('[section:2cfcivj6] an answer that neither approves nor rejects asks the gate again instead of going on', async () => {
    steps = ['s1', 's2'];
    const first = await startNew({ gates: 'step' });
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'step-gate' });

    const unclear = await resume('hmm, not sure');
    await expect(unclear.run).resolves.toEqual({ state: 'waiting', reason: 'step-gate' });
    expect(turns).toEqual(['planner', 'builder']);
    const file = readWorkflowRunFile(runsRootAbs(), RUN_ID)!;
    expect(file.done).toBe(false);
    expect(file.waiting).toMatchObject({ reason: 'step-gate', at: 'steps[0]/gate' });
    expect(file.waiting!.question).toMatch(/^The answer "hmm, not sure" neither approves nor rejects the gate\. /);
    expect(file.waiting!.question).toContain('`reject`');

    const approved = await resume('approve');
    await expect(approved.run).resolves.toEqual({ state: 'waiting', reason: 'step-gate' });
    expect(turns).toEqual(['planner', 'builder', 'builder']);
    expect(readWorkflowRunFile(runsRootAbs(), RUN_ID)!.waiting).toMatchObject({ at: 'steps[1]/gate' });

    const last = await resume('approve');
    await expect(last.run).resolves.toEqual({ state: 'done' });
    expect(turns).toEqual(['planner', 'builder', 'builder', 'auditor', 'finalize']);
    expect(marked()).toBe(true);
  });
});
