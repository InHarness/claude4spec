/**
 * 2.1.129 — M66 (Workflow Runs): the `context-agent` node, through the public
 * entry of the loop (`startWorkflowRun`) over small descriptions:
 *
 *  - `4wjznbrz`, `8icfbtzp`: the sub-thread is opened by the server turn
 *    function — the run's workflow thread as its parent, the node's
 *    `contextType`, rendered `args`, `planMode`, `model` and `effort`, the pin
 *    `{ runPath, node, path }`, background tasks off and the rendered prompt;
 *  - `4wjznbrz`: the accepted result is stored under the instance's path;
 *    `stopped-early` repeats the instance in a fresh sub-thread; a turn without
 *    a valid result gets {@link MAX_NUDGES} nudges, then a fresh sub-thread
 *    (`attempt` grows), and after two fresh sub-threads `waiting:
 *    no-valid-result`; a question of the agent is `waiting: role-question`
 *    with no nudge; the answer's block goes to the prompt of every sub-thread
 *    of the instance that runs after the answer;
 *  - `surkms5e`: the snapshots before the node; a changed file after a node in
 *    plan mode, or a new commit after a node, is `waiting: unclear-state`.
 *
 * Real git over a temporary repository; the agent turn is a stub.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OpenThreadAndRunTurnInput, OpenThreadAndRunTurnResult } from '../services/server-turn.js';
import type { WorkflowRunFile } from '../../shared/workflow-runs.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import type { WorkflowDescription, WorkflowDescriptionNode } from './description.js';
import { nodeFieldsAt } from './graph-walk.js';
import { agentThreadOpening, engineAnswerBlock, MAX_NUDGES, startWorkflowRun, SUBMIT_RESULT_INSTRUCTION, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { contextAgentSubthreadOpening } from './node-types.js';
import { PendingWorkflowResults } from './role-results.js';
import { newWorkflowRunFile, readWorkflowRunFile } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';
import { TEST_WORKFLOW_RELEASE, TEST_WORKFLOW_RELEASE_SHA, testWorkflowDescription, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

type AgentNode = Extract<WorkflowDescriptionNode, { type: 'context-agent' }>;

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'a'; // the input's file name (M66 1rjdg8u6)
const INPUT = { kind: 'plans', projectId: 'p', path: 'a.md' };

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
  workflow: { name: 'agent-flow', input: { kind: 'plan', project: 'spec' }, commitRepository: 'spec', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('executor', 'writing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

const RESULT_SCHEMA = { type: 'object', properties: { summary: { type: 'string' } } };

/** One agent `work`, then its commit (M66 j50xaclv; with no change it leaves through `empty`) and the end; `over` adds to the agent node. */
function oneAgent(over: Record<string, unknown> = {}): Record<string, unknown> {
  return testWorkflowDescription(DECL, {
    entry: 'work',
    nodes: {
      work: { type: 'context-agent', contextType: 'chat', prompt: 'Work on run {{run.id}}.', result: RESULT_SCHEMA, ...over },
      save: { type: 'commit', subject: 'work' },
      done: { type: 'end', reason: 'finished' },
    },
    edges: [
      { from: 'work', port: 'next', to: 'save' },
      { from: 'save', port: 'next', to: 'done' },
      { from: 'save', port: 'empty', to: 'done' },
    ],
  });
}

let dir: string;
let turns: OpenThreadAndRunTurnInput[];
let results: PendingWorkflowResults;

function gitIn(...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
}

function runsRoot() {
  return { rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) };
}

function runFile(): WorkflowRunFile {
  return readWorkflowRunFile(runsRoot(), RUN_ID)!;
}

function project(description: Record<string, unknown>): WorkflowStartProject {
  const root = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const roots = {
    byKind: (kind: string) => (kind === 'workflow-runs' ? [root] : []),
    list: () => [root],
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: 'p',
    projectDir: dir,
    roots,
    // The project's Capability Model: every subject and switch.
    capabilities: { has: () => true },
    repoRootFor: () => dir,
    readSetting: () => undefined,
    workflowSource: testWorkflowSource([DECL], { [DECL.workflow.name]: description }),
  };
}

/** What one turn of the stub does: the call's number (from 1), the input; returns the turn's answer. */
type TurnScript = (n: number, input: OpenThreadAndRunTurnInput, threadId: string) => Partial<OpenThreadAndRunTurnResult> | void;

let fresh = 0;

function deps(script: TurnScript): WorkflowLoopDeps {
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: { findByRunPath: () => 'wf-thread', create: () => 'wf-thread', markSettled: () => {} },
    runTurn: async (input) => {
      turns.push(input);
      const threadId = 'threadId' in input.thread ? input.thread.threadId : `sub-${++fresh}`;
      const over = script(turns.length, input, threadId) ?? {};
      return { threadId, outcome: { status: 'completed' }, ...over };
    },
  };
}

const startNew = (description: Record<string, unknown>, script: TurnScript) =>
  startWorkflowRun(project(description), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps(script));

/** The turns that opened a sub-thread (not nudges). */
const opened = () => turns.filter((t) => !('threadId' in t.thread));

const submit = (threadId: string, status: 'finished' | 'stopped-early', extra: Record<string, unknown> = {}) =>
  results.submit(threadId, { node: 'work', path: 'work', status, result: { status, ...extra } });

beforeEach(() => {
  resetLoopLocksForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-agent-node-'));
  fs.mkdirSync(path.join(dir, RUNS_DIR), { recursive: true });
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'Test');
  gitIn('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;\n');
  gitIn('add', 'a.ts');
  gitIn('commit', '-q', '-m', 'initial');
  turns = [];
  results = new PendingWorkflowResults();
  fresh = 0;
});

afterEach(() => {
  resetLoopLocksForTests();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the opening of the sub-thread (M66 4wjznbrz, 8icfbtzp)', () => {
  it('renders `args`, `model` and `effort` at the instance and carries the parent, `contextType`, `planMode`, the pin and the prompt', () => {
    const description = {
      ...oneAgent(),
      name: 'agent-flow',
    } as unknown as WorkflowDescription;
    const file = newWorkflowRunFile({
      id: RUN_ID,
      workflowProject: DECL.workflow.name,
      source: { release: TEST_WORKFLOW_RELEASE, releaseSha: TEST_WORKFLOW_RELEASE_SHA },
      input: INPUT,
      createdBy: 'me',
      baseSha: 'a'.repeat(40),
      settings: {},
    });
    const node: AgentNode = {
      type: 'context-agent',
      contextType: 'plan',
      args: { planPath: 'plans/{{run.id}}.md' },
      planMode: true,
      model: 'opus',
      effort: 'high',
      prompt: 'Work.',
      result: RESULT_SCHEMA,
    };
    const pin = { runPath: `${RUN_ID}.json`, node: 'work', path: 'work' };
    // M66 `8icfbtzp`: the value and the opening come from the type's executor, resolved at the instance.
    const opening = contextAgentSubthreadOpening(nodeFieldsAt({ description, file }, 'work', node));
    const { input, unsupportedArgs } = agentThreadOpening('wf-thread', RUN_ID, 'work', opening, pin, 'The prompt.');
    expect(unsupportedArgs).toEqual([]);
    expect(input).toMatchObject({
      thread: { contextType: 'plan', parentThreadId: 'wf-thread', workflowStepPin: pin, planPath: `plans/${RUN_ID}.md`, planMode: true },
      prompt: 'The prompt.',
      disableBackgroundTasks: true,
      endTurnOnQuestion: true,
      model: 'opus',
      effort: 'high',
    });
  });

  it('without `model` and `effort` the turn takes the server\'s defaults; `briefPath` and `patchPath` reach the turn function, another argument is named', () => {
    const description = { ...oneAgent(), name: 'agent-flow' } as unknown as WorkflowDescription;
    const file = newWorkflowRunFile({
      id: RUN_ID,
      workflowProject: DECL.workflow.name,
      source: { release: TEST_WORKFLOW_RELEASE, releaseSha: TEST_WORKFLOW_RELEASE_SHA },
      input: INPUT,
      createdBy: 'me',
      baseSha: 'a'.repeat(40),
      settings: {},
    });
    const node: AgentNode = { type: 'context-agent', contextType: 'codebase_chat', args: { briefPath: 'b.md' }, prompt: 'Work.', result: RESULT_SCHEMA };
    const openingOf = (n: AgentNode) => contextAgentSubthreadOpening(nodeFieldsAt({ description, file }, 'work', n));
    const { input, unsupportedArgs } = agentThreadOpening('wf-thread', RUN_ID, 'work', openingOf(node), { runPath: 'r1.json', node: 'work', path: 'work' }, 'P');
    expect(input).not.toHaveProperty('model');
    expect(input).not.toHaveProperty('effort');
    expect(input.thread).not.toHaveProperty('planMode');
    // M66 `8icfbtzp`: `args` keys map onto the `Wątek` column — `briefPath` ↔ `brief_path`.
    expect(input.thread).toMatchObject({ contextType: 'codebase_chat', briefPath: 'b.md' });
    expect(unsupportedArgs).toEqual([]);
    const patchNode: AgentNode = {
      type: 'context-agent',
      contextType: 'patch',
      args: { patchPath: 'p.md', other: 'x' },
      prompt: 'Work.',
      result: RESULT_SCHEMA,
    };
    const patched = agentThreadOpening('wf-thread', RUN_ID, 'work', openingOf(patchNode), { runPath: 'r1.json', node: 'work', path: 'work' }, 'P');
    expect(patched.input.thread).toMatchObject({ contextType: 'patch', patchPath: 'p.md' });
    expect(patched.input.thread).not.toHaveProperty('briefPath');
    expect(patched.unsupportedArgs).toEqual(['other']);
  });

  it('[ac:ac-m72-podwatek-enabletransagent-false-bez-runtransagent] [section:0n2vkgtm] the node\'s enableTransagent: false reaches the step pin of its sub-thread; without the field, or with true, the pin has none', async () => {
    const fieldsOf = (over: Partial<AgentNode>) =>
      contextAgentSubthreadOpening({ type: 'context-agent', contextType: 'chat', prompt: 'P', result: RESULT_SCHEMA, ...over });
    expect(fieldsOf({ enableTransagent: false })).toMatchObject({ enableTransagent: false });
    expect(fieldsOf({ enableTransagent: true })).not.toHaveProperty('enableTransagent');
    expect(fieldsOf({})).not.toHaveProperty('enableTransagent');

    const off = await startNew(oneAgent({ enableTransagent: false }), (_n, _input, threadId) => submit(threadId, 'finished', { summary: 's' }));
    await expect(off.run).resolves.toEqual({ state: 'done' });
    expect(opened()[0]!.thread).toMatchObject({
      workflowStepPin: { runPath: `${RUN_ID}.json`, node: 'work', path: 'work', enableTransagent: false },
    });
  });

  it('[ac:ac-m72-podwatek-bez-enabletransagent-ma-runtransagent] [section:0n2vkgtm] a node without enableTransagent pins its sub-thread with no turn-dispatch restriction', async () => {
    const started = await startNew(oneAgent(), (_n, _input, threadId) => submit(threadId, 'finished', { summary: 's' }));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const pin = (opened()[0]!.thread as { workflowStepPin?: Record<string, unknown> }).workflowStepPin;
    expect(pin).toEqual({ runPath: `${RUN_ID}.json`, node: 'work', path: 'work' });
  });

  it('a run opens one sub-thread of the workflow thread, pinned to the instance, with the rendered prompt; snapshots are taken before the node', async () => {
    const seen: { file: WorkflowRunFile | null } = { file: null };
    const started = await startNew(oneAgent(), (_n, _input, threadId) => {
      seen.file = runFile();
      submit(threadId, 'finished', { summary: 'done it' });
    });
    await expect(started.run).resolves.toEqual({ state: 'done' });

    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      thread: { contextType: 'chat', parentThreadId: 'wf-thread', workflowStepPin: { runPath: `${RUN_ID}.json`, node: 'work', path: 'work' } },
      disableBackgroundTasks: true,
    });
    expect(turns[0]!.prompt).toContain(`Work on run ${RUN_ID}.`);
    // M66 surkms5e: the snapshot of the run's last commit and the one before the instance.
    expect(seen.file!.treeSnapshot).not.toBeNull();
    expect(seen.file!.instanceSnapshot).toMatchObject({ at: 'work' });
    expect(seen.file!.nodes.work).toMatchObject({ status: 'running', attempt: 1 });
  });
});

describe('the result (M66 4wjznbrz)', () => {
  it('the accepted result is stored in nodes[path].result and the walk leaves through `next`', async () => {
    const started = await startNew(oneAgent(), (_n, _input, threadId) => submit(threadId, 'finished', { summary: 'done it' }));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(runFile().nodes.work).toMatchObject({ status: 'done', attempt: 1, result: { status: 'finished', summary: 'done it' } });
  });

  it('`stopped-early` is stored and repeats the same instance in a fresh sub-thread', async () => {
    const atSecond: { file: WorkflowRunFile | null } = { file: null };
    const started = await startNew(oneAgent(), (n, _input, threadId) => {
      if (n === 1) return void submit(threadId, 'stopped-early', { summary: 'half' });
      atSecond.file = runFile();
      submit(threadId, 'finished', { summary: 'all' });
    });
    await expect(started.run).resolves.toEqual({ state: 'done' });

    expect(turns).toHaveLength(2);
    expect(opened()).toHaveLength(2);
    expect(atSecond.file!.nodes.work).toMatchObject({ status: 'running', attempt: 2, result: { status: 'stopped-early', summary: 'half' } });
    expect(runFile().nodes.work).toMatchObject({ status: 'done', result: { status: 'finished', summary: 'all' } });
  });

  it(`a turn without a valid result gets ${MAX_NUDGES} nudges, then a fresh sub-thread; after two fresh sub-threads \`waiting: no-valid-result\``, async () => {
    const started = await startNew(oneAgent(), () => undefined);
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'no-valid-result' });

    // Three sub-threads (the first and two fresh ones), each with its nudges.
    expect(opened()).toHaveLength(3);
    expect(turns).toHaveLength(3 * (1 + MAX_NUDGES));
    const nudges = turns.filter((t) => 'threadId' in t.thread);
    expect(nudges.every((t) => t.prompt.includes('submit_result'))).toBe(true);
    // The nudges go to the sub-thread they follow.
    expect(turns.slice(1, 1 + MAX_NUDGES).map((t) => (t.thread as { threadId: string }).threadId)).toEqual(['sub-1', 'sub-1']);
    const file = runFile();
    expect(file.waiting).toMatchObject({ at: 'work', reason: 'no-valid-result' });
    expect(file.nodes.work).toMatchObject({ status: 'running', attempt: 3 });
  });

  it('a question of the agent is `waiting: role-question` with its text, with no nudge', async () => {
    const started = await startNew(oneAgent(), () => ({ question: 'Which module do I change?', outcome: { status: 'error', code: 'ABORTED', message: 'aborted' } }));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'role-question' });
    expect(turns).toHaveLength(1);
    expect(runFile().waiting).toMatchObject({ at: 'work', reason: 'role-question', question: 'Which module do I change?' });
  });

  it('the answer goes to the prompt of every sub-thread of the instance that runs after it', async () => {
    const first = await startNew(oneAgent(), () => ({ question: 'Which module do I change?' }));
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'role-question' });
    turns = [];

    const resumed = await startWorkflowRun(
      project(oneAgent()),
      { kind: 'resume', id: RUN_ID, answer: 'M66 only.' },
      deps((n, _input, threadId) => {
        // The first sub-thread gives no result (with its nudges); the fresh one finishes.
        if (n > 1 + MAX_NUDGES) submit(threadId, 'finished', { summary: 'ok' });
      }),
    );
    await expect(resumed.run).resolves.toEqual({ state: 'done' });

    const block = engineAnswerBlock('Which module do I change?', 'M66 only.');
    expect(opened()).toHaveLength(2);
    for (const t of opened()) expect(t.prompt).toContain(block);
    expect(runFile().decisions).toEqual([expect.objectContaining({ reason: 'role-question', answer: 'M66 only.' })]);
  });
});

describe('2.1.176: the first message and a value with a posture pinned to plan mode (M66 4wjznbrz, surkms5e; M72 0n2vkgtm)', () => {
  it('[ac:ac-pierwsza-wiadomosc-podwatku-workflow] the first message of every sub-thread carries the fixed instruction of the result through submit_result', async () => {
    const started = await startNew(oneAgent({ contextType: 'pages_reader' }), (_n, _input, threadId) => submit(threadId, 'finished', { summary: 's' }));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(SUBMIT_RESULT_INSTRUCTION).toContain('submit_result');
    expect(SUBMIT_RESULT_INSTRUCTION).toContain('validate_result');
    expect(SUBMIT_RESULT_INSTRUCTION).toMatch(/ask your question/);
    expect(SUBMIT_RESULT_INSTRUCTION).toMatch(/prose/);
    expect(opened()).toHaveLength(1);
    expect(opened()[0]!.prompt).toContain(SUBMIT_RESULT_INSTRUCTION);
    expect(opened()[0]!.thread).toMatchObject({ contextType: 'pages_reader' });
    // The node of a pinned posture gives no planMode: the row decides it.
    expect(opened()[0]!.thread).not.toHaveProperty('planMode');
  });

  it('[ac:ac-instancja-wezla-context-agent-w-warto] a file changed by a pages_reader instance is `waiting: unclear-state`', async () => {
    const started = await startNew(oneAgent({ contextType: 'pages_reader' }), (_n, _input, threadId) => {
      fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 2;\n');
      submit(threadId, 'finished');
    });
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    const file = runFile();
    expect(file.waiting).toMatchObject({ at: 'work', reason: 'unclear-state' });
    expect(file.waiting!.question).toContain('a.ts');
  });

  it('[ac:ac-instancja-wezla-context-agent-wznowio] a pages_reader instance resumed after role-question starts in a fresh sub-thread', async () => {
    const first = await startNew(oneAgent({ contextType: 'pages_reader' }), () => ({ question: 'Which page do I read?' }));
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'role-question' });
    const before = opened().map((t) => t.thread);
    turns = [];

    const resumed = await startWorkflowRun(
      project(oneAgent({ contextType: 'pages_reader' })),
      { kind: 'resume', id: RUN_ID, answer: 'The M66 page.' },
      deps((_n, _input, threadId) => submit(threadId, 'finished', { summary: 'ok' })),
    );
    await expect(resumed.run).resolves.toEqual({ state: 'done' });

    expect(before).toHaveLength(1);
    expect(turns).toHaveLength(1);
    // A new sub-thread is opened (no `threadId` of the earlier one), with the answer in its prompt.
    expect(opened()).toHaveLength(1);
    expect(opened()[0]!.thread).toMatchObject({ contextType: 'pages_reader', workflowStepPin: { node: 'work', path: 'work' } });
    expect(opened()[0]!.prompt).toContain(engineAnswerBlock('Which page do I read?', 'The M66 page.'));
    expect(runFile().nodes.work).toMatchObject({ status: 'done', result: { status: 'finished', summary: 'ok' } });
  });
});

describe('the posture after the node (M66 surkms5e)', () => {
  it('a file changed during a node in plan mode is `waiting: unclear-state`', async () => {
    const started = await startNew(oneAgent({ planMode: true }), (_n, _input, threadId) => {
      fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 2;\n');
      submit(threadId, 'finished');
    });
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    const file = runFile();
    expect(file.waiting).toMatchObject({ at: 'work', reason: 'unclear-state' });
    expect(file.waiting!.question).toContain('plan mode');
    expect(file.waiting!.question).toContain('a.ts');
  });

  it('a file changed during a node without plan mode belongs to its turn', async () => {
    const base = gitIn('rev-parse', 'HEAD').trim();
    const started = await startNew(
      testWorkflowDescription(DECL, {
        entry: 'work',
        nodes: {
          work: { type: 'context-agent', contextType: 'chat', prompt: 'Work.', result: RESULT_SCHEMA },
          save: { type: 'commit', subject: 'Save' },
          done: { type: 'end' },
        },
        edges: [
          { from: 'work', port: 'next', to: 'save' },
          { from: 'save', port: 'next', to: 'done' },
        ],
      }),
      (_n, _input, threadId) => {
        fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 2;\n');
        submit(threadId, 'finished');
      },
    );
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(runFile().waiting).toBeNull();
    expect(gitIn('log', '--name-only', '--format=', `${base}..HEAD`).split('\n')).toContain('a.ts');
  });

  it('a new commit during a node is `waiting: unclear-state`', async () => {
    const started = await startNew(oneAgent(), (_n, _input, threadId) => {
      fs.writeFileSync(path.join(dir, 'b.ts'), 'export const b = 1;\n');
      gitIn('add', 'b.ts');
      gitIn('commit', '-q', '-m', 'agent commit');
      submit(threadId, 'finished');
    });
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    const file = runFile();
    expect(file.waiting).toMatchObject({ at: 'work', reason: 'unclear-state' });
    expect(file.waiting!.question).toContain('new commit');
  });
});
