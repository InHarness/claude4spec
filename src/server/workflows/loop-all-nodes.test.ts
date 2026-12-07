/**
 * 2.1.122 — M66 (Workflow Runs), `metjxutm` at the level of the engine: the
 * first message of a role thread fills `{{all.nodes.<id>.<field>}}` from the
 * instances finished before that thread — an empty list before any, then the
 * list of the field's values in execution order.
 *
 * The loop runs for real over a temporary code repository with real git and
 * an in-memory thread store; the role turn is a stub that records its prompt,
 * changes a file and submits `finished` with one deviation.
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
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { stepResultsReport } from './report.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { workflowDeclarationProblems } from './registry.js';
import { PendingWorkflowResults } from './role-results.js';
import { newWorkflowRunFile, writeWorkflowRunFile } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'r1';
const INPUT = { kind: 'brief', projectId: 'app-spec', path: 'b.md' };

const role = (name: string, kind: WorkflowRole['kind'], template = `Do the ${name} work.`): WorkflowRole => ({
  name,
  kind,
  contextType: 'chat',
  pinnedArtifact: null,
  instructions: { kind: 'template', snippet: `${name}-template`, template },
  roleTools: [],
  resultSchema: { snippet: `${name}-result`, validate: () => [] },
  verdicts: null,
});

const BUILDER_TEMPLATE = 'Do the builder work.\nKnown deviations: [{{all.nodes.builder.deviations}}]{{#all.nodes.builder.deviations}} (read them){{/all.nodes.builder.deviations}}';

const DECL: WorkflowDeclaration = {
  workflow: { name: 'code-flow', input: { kind: 'brief', project: 'spec' }, commitRepository: 'code', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('planner', 'planning'), role('builder', 'writing', BUILDER_TEMPLATE)],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: (_file, stepId) => `step ${stepId}`, beforeStepCommit: null },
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
      turns++;
      prompts.push(input.prompt);
      fs.writeFileSync(path.join(codeRepo, 'src.ts'), `export const turn = ${turns};\n`);
      const threadId = `sub-${turns}`;
      results.submit(threadId, { role: 'builder', result: { status: 'finished', deviations: [`d${turns}`] }, status: 'finished' });
      return { threadId, outcome: { status: 'completed' } };
    },
  };
}

/** A planned run, its plan committed: steps `s1`, `s2`, `s3`, all `pending`. */
function plannedRun(): void {
  const file = newWorkflowRunFile({
    id: RUN_ID,
    workflow: DECL.workflow.name,
    input: INPUT,
    createdBy: 'user',
    baseSha: gitIn('rev-parse', 'HEAD').trim(),
    settings: { 'demo.maxRounds': 1 },
  });
  file.steps = ['s1', 's2', 's3'].map((id) => ({ id, fields: {}, status: 'pending' as const, round: 0, baseSha: null, result: null, findings: [] }));
  writeWorkflowRunFile(runsRootAbs(), file);
  gitIn('add', RUNS_DIR);
  gitIn('commit', '-q', '-m', `Plan of workflow run ${RUN_ID}`, '-m', `${TRAILER_WORKFLOW_RUN}: ${RUN_ID}\n${TRAILER_STEP}: ${STEP_PLAN}`);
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
  it('the declaration whose template reads all.nodes of a declared role enters the registry', () => {
    // The fixture leaves the module's L17 settings out; only the rules of all.nodes are looked at here.
    expect(workflowDeclarationProblems(DECL, new Set(['chat'])).filter((p) => p.includes('all.nodes'))).toEqual([]);
  });

  it('is an empty list before any instance of the node finished, then the values of every finished instance in execution order', async () => {
    plannedRun();
    const started = await startWorkflowRun(project(), { kind: 'resume', id: RUN_ID }, deps());
    await started.run;
    expect(prompts).toHaveLength(3);
    // Before any builder finished: an empty list, and the block is dropped.
    expect(prompts[0]).toContain('Known deviations: []');
    expect(prompts[0]).not.toContain('(read them)');
    expect(prompts[0]).not.toContain('{{');
    // After s1: the deviation of s1; after s2: both, in execution order.
    expect(prompts[1]).toContain('Known deviations: [- d1] (read them)');
    expect(prompts[2]).toContain('Known deviations: [- d1\n- d2] (read them)');
  });
});

describe('all.nodes in a role template at registration (M66 j50xaclv)', () => {
  it('refuses a role template whose all.nodes names no declared role, or reaches deeper than one field', () => {
    const bad: WorkflowDeclaration = {
      ...DECL,
      roles: [role('planner', 'planning', '{{all.nodes.ghost.notes}} {{all.nodes.builder.deviations.kind}}'), DECL.roles[1]!],
    };
    const problems = workflowDeclarationProblems(bad, new Set(['chat'])).join('\n');
    expect(problems).toMatch(/Role: planner: all\.nodes\.ghost\.notes names node ghost, which is not a declared role/);
    expect(problems).toMatch(/Role: planner: all\.nodes\.builder\.deviations\.kind reaches deeper than one field/);
  });
});
