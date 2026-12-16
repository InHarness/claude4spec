/**
 * 2.1.193 — M66 (Workflow Runs): the run conditions of a node type, checked
 * by the engine before every instance (M66 `2cfcivj6`, `1juyomaa`, `surkms5e`;
 * L23 `k2ed75wr`; M72 `0n2vkgtm`), through the public entry of the loop:
 *
 *  - an unmet run condition is `waiting: node-unrunnable` at the instance,
 *    with the node, the project of execution and the missing value; the
 *    executor is not called and the instance has no result;
 *  - its stop commit carries the work of the nodes before the instance;
 *  - an answer checks the conditions again: still unmet, the same reason.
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
import { nodeUnrunnableQuestion, startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { readWorkflowRunFile } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';
import { testWorkflowDescription, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'a';
const INPUT = { kind: 'plans', projectId: 'p', path: 'a.md' };

const role = (name: string): WorkflowRole => ({
  name,
  kind: 'writing',
  contextType: 'chat',
  pinnedArtifact: null,
  instructions: { kind: 'template', snippet: `${name}-template`, template: `Do the ${name} work.` },
  roleTools: [],
  resultSchema: { snippet: `${name}-result`, validate: () => [] },
  verdicts: null,
});

const DECL: WorkflowDeclaration = {
  workflow: { name: 'unrunnable-flow', input: { kind: 'plan', project: 'spec' }, commitRepository: 'spec', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('executor')],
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

/** An agent `prep` that changes the tree, then the agent `fix` (`over` adds to it), its commit and the end. */
function twoAgents(over: Record<string, unknown>): Record<string, unknown> {
  return testWorkflowDescription(DECL, {
    entry: 'prep',
    nodes: {
      prep: { type: 'context-agent', contextType: 'chat', prompt: 'Prepare.', result: RESULT_SCHEMA },
      fix: { type: 'context-agent', prompt: 'Fix.', result: RESULT_SCHEMA, ...over },
      save: { type: 'commit', subject: 'fix' },
      done: { type: 'end', reason: 'finished' },
    },
    edges: [
      { from: 'prep', port: 'next', to: 'fix' },
      { from: 'fix', port: 'next', to: 'save' },
      { from: 'save', port: 'next', to: 'done' },
      { from: 'save', port: 'empty', to: 'done' },
    ],
  });
}

let dir: string;
let turns: OpenThreadAndRunTurnInput[];
let results: PendingWorkflowResults;
let fresh = 0;

const gitIn = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
const runFile = (): WorkflowRunFile => readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(dir, RUNS_DIR) }, RUN_ID)!;

function project(description: Record<string, unknown>): WorkflowStartProject {
  const root = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  return {
    projectId: 'p',
    projectDir: dir,
    roots: { byKind: (kind: string) => (kind === 'workflow-runs' ? [root] : []), list: () => [root] } as unknown as WorkflowStartProject['roots'],
    capabilities: { has: () => true },
    repoRootFor: () => dir,
    readSetting: () => undefined,
    workflowSource: testWorkflowSource([DECL], { [DECL.workflow.name]: description }),
  };
}

/** Every opened sub-thread of `prep` changes `b.ts` and finishes. */
function deps(): WorkflowLoopDeps {
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: { findByRunPath: () => 'wf-thread', create: () => 'wf-thread', markSettled: () => {} },
    runTurn: async (input): Promise<OpenThreadAndRunTurnResult> => {
      turns.push(input);
      const threadId = 'threadId' in input.thread ? input.thread.threadId : `sub-${++fresh}`;
      const pin = 'workflowStepPin' in input.thread ? input.thread.workflowStepPin : undefined;
      if (pin) {
        if (pin.node === 'prep') fs.writeFileSync(path.join(dir, 'b.ts'), 'export const b = 1;\n');
        results.submit(threadId, { node: pin.node, path: pin.path, status: 'finished', result: { status: 'finished', summary: 'ok' } });
      }
      return { threadId, outcome: { status: 'completed' } };
    },
  };
}

const startNew = (description: Record<string, unknown>) =>
  startWorkflowRun(project(description), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps());

/** The sub-threads opened for the node `node`. */
const openedFor = (node: string) =>
  turns.filter((t) => !('threadId' in t.thread) && (t.thread as { workflowStepPin?: { node: string } }).workflowStepPin?.node === node);

beforeEach(() => {
  resetLoopLocksForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-node-unrunnable-'));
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

describe('2.1.193: waiting: node-unrunnable (M66 2cfcivj6, 1juyomaa)', () => {
  it('[ac:ac-instancja-z-niespelnionym-warunkiem-w] [ac:ac-instancja-wezla-context-agent-z-conte] a contextType outside the registry of the project stops the run at the instance, with the node and the missing value', async () => {
    const started = await startNew(twoAgents({ contextType: 'no-such-context-type' }));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'node-unrunnable' });
    const file = runFile();
    expect(file.waiting).toMatchObject({ at: 'fix', reason: 'node-unrunnable' });
    expect(file.waiting!.question).toContain('fix');
    expect(file.waiting!.question).toContain('project p');
    expect(file.waiting!.question).toContain('no-such-context-type');
    // The executor was not called: no sub-thread of `fix`, no result of the instance.
    expect(openedFor('fix')).toHaveLength(0);
    expect(file.nodes.fix?.result ?? null).toBeNull();
    expect(file.nodes.prep).toMatchObject({ status: 'done' });
  });

  it('[ac:ac-instancja-wezla-context-agent-w-warto-2] a value with a mandatory anchoring without its args key is node-unrunnable naming the key', async () => {
    const started = await startNew(twoAgents({ contextType: 'patch' }));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'node-unrunnable' });
    expect(runFile().waiting!.question).toContain('patchPath');
  });

  it('[ac:ac-instancja-wezla-context-agent-z-planm] planMode at a value whose posture does not follow the thread flag is node-unrunnable', async () => {
    const started = await startNew(twoAgents({ contextType: 'pages_reader', planMode: true }));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'node-unrunnable' });
    expect(runFile().waiting!.question).toContain('planMode');
  });

  it('[ac:ac-commit-zatrzymania-przy-waiting-node] the stop commit carries the work of the nodes before the instance', async () => {
    const started = await startNew(twoAgents({ contextType: 'no-such-context-type' }));
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'node-unrunnable' });
    const message = gitIn('log', '-1', '--format=%B');
    expect(message).toContain('C4s-Stop: waiting');
    expect(message).toContain('C4s-Step: fix');
    const files = gitIn('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean);
    expect(files).toContain('b.ts');
    expect(files).toContain(`${RUNS_DIR}/${RUN_ID}.json`);
  });

  it('[ac:ac-odpowiedz-na-waiting-node-unrunnable] an answer with the condition still unmet leaves the run in waiting: node-unrunnable', async () => {
    const description = twoAgents({ contextType: 'no-such-context-type' });
    const first = await startNew(description);
    await expect(first.run).resolves.toEqual({ state: 'waiting', reason: 'node-unrunnable' });

    const resumed = await startWorkflowRun(project(description), { kind: 'resume', id: RUN_ID, answer: 'Try again.' }, deps());
    await expect(resumed.run).resolves.toEqual({ state: 'waiting', reason: 'node-unrunnable' });
    const file = runFile();
    expect(file.waiting).toMatchObject({ at: 'fix', reason: 'node-unrunnable' });
    expect(file.decisions).toEqual([expect.objectContaining({ at: 'fix', reason: 'node-unrunnable', answer: 'Try again.' })]);
    expect(openedFor('fix')).toHaveLength(0);
  });

  it('the question names the node, the project, the condition and the missing value', () => {
    const q = nodeUnrunnableQuestion({ nodeId: 'fix', at: 'stages[0]/fix', projectId: 'app', condition: 'context-type', value: 'patchPath', message: 'needs the argument patchPath' });
    for (const part of ['fix', 'stages[0]/fix', 'app', 'context-type', 'patchPath']) expect(q).toContain(part);
  });
});
