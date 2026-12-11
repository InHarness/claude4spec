/**
 * 2.1.122 — M66 (Workflow Runs), `metjxutm` at the level of the engine: the
 * first message of a role thread fills `{{all.nodes.<id>.<field>}}` from the
 * instances finished before that thread — an empty list before any, then the
 * list of the field's values in execution order.
 *
 * The loop runs for real over a temporary code repository with real git and
 * an in-memory thread store; the agent turn is a stub: the planner lists three
 * steps, and each builder records its prompt, changes a file and submits
 * `finished` with one deviation.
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
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';
import { testWorkflowDescription, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const INPUT = { kind: 'briefs', projectId: 'app-spec', path: `${RUN_ID}.md` };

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

const BUILDER_TEMPLATE = 'Do the builder work.\nKnown deviations: [{{all.nodes.builder.deviations}}]{{#all.nodes.builder.deviations}} (read them){{/all.nodes.builder.deviations}}';

const DECL: WorkflowDeclaration = {
  workflow: { name: 'code-flow', input: { kind: 'brief', project: 'spec' }, commitRepository: 'code', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('planner', 'planning'), role('builder', 'writing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: (_file, stepId) => `step ${stepId}`, beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => true, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

const agent = (prompt: string, properties: Record<string, unknown>) => ({ type: 'context-agent', contextType: 'chat', prompt, result: { type: 'object', properties } });

/** The planner lists the steps; every step runs the builder, then its commit. */
const DESCRIPTION = testWorkflowDescription(DECL, {
  entry: 'planner',
  nodes: {
    planner: { ...agent('Plan the brief.', { steps: { type: 'array', items: { type: 'string' } } }), planMode: true },
    steps: {
      type: 'forEach',
      items: 'nodes.planner.steps',
      as: 'step',
      body: {
        entry: 'builder',
        nodes: {
          builder: agent(BUILDER_TEMPLATE, { deviations: { type: 'array', items: { type: 'string' } } }),
          save: { type: 'commit', subject: 'step {{step}}' },
        },
        edges: [{ from: 'builder', port: 'next', to: 'save' }],
      },
    },
    done: { type: 'end' },
  },
  edges: [
    { from: 'planner', port: 'next', to: 'steps' },
    { from: 'steps', port: 'next', to: 'done' },
  ],
});

let codeRepo: string;
let chatDb: Database.Database;
let chat: ChatService;
let results: PendingWorkflowResults;
let turns: number;
let prompts: string[];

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
    registry: new Map([[DECL.workflow.name, DECL]]),
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: {
      findByRunPath: (runPath) => chat.findWorkflowThreadByRunPath(runPath),
      create: (input) => createWorkflowThread(chat, input),
      markSettled: () => {},
    },
    runTurn: async (input) => {
      turns++;
      const threadId = `sub-${turns}`;
      const pin = 'workflowStepPin' in input.thread ? input.thread.workflowStepPin : null;
      if (!pin) throw new Error('every turn opens a pinned sub-thread here');
      if (pin.node === 'planner') {
        results.submit(threadId, { node: pin.node, path: pin.path, status: 'finished', result: { status: 'finished', steps: ['s1', 's2', 's3'] } });
      } else {
        prompts.push(input.prompt);
        fs.writeFileSync(path.join(codeRepo, 'src.ts'), `export const turn = ${turns};\n`);
        results.submit(threadId, { node: pin.node, path: pin.path, status: 'finished', result: { status: 'finished', deviations: [`d${prompts.length}`] } });
      }
      return { threadId, outcome: { status: 'completed' } };
    },
  };
}

beforeEach(() => {
  resetLoopLocksForTests();
  codeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-all-nodes-'));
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
  turns = 0;
  prompts = [];
});

afterEach(() => {
  resetLoopLocksForTests();
  chatDb.close();
  fs.rmSync(codeRepo, { recursive: true, force: true });
});

describe('all.nodes in the first message of a role thread (M66 metjxutm)', () => {
  it('is an empty list before any instance of the node finished, then the values of every finished instance in execution order', async () => {
    const started = await startWorkflowRun(project(), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, deps());
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(prompts).toHaveLength(3);
    // Before any builder finished: an empty list, and the block is dropped.
    expect(prompts[0]).toContain('Known deviations: []');
    expect(prompts[0]).not.toContain('(read them)');
    expect(prompts[0]).not.toContain('{{');
    // After steps[0]: the deviation of s1; after steps[1]: both, in execution order.
    expect(prompts[1]).toContain('Known deviations: [- d1] (read them)');
    expect(prompts[2]).toContain('Known deviations: [- d1\n- d2] (read them)');
  });
});

