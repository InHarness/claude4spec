/**
 * 2.1.129 — M66 (Workflow Runs), `g7e2ozoz`, `zlcd5pr6`: the commit node of a
 * workflow description, through the public entry of the loop
 * (`startWorkflowRun`):
 *
 *  - the files changed since the run's last commit, in any project of the
 *    commit repository, and the run file; the subject rendered (never starting
 *    with `run <runId>: `), the body with every check's result since then, the
 *    trailers `C4s-Workflow-Run` and `C4s-Step: <instance path of the node>`;
 *  - no file a context agent changed — no commit, the port `empty`; a check's
 *    trace alone does not count;
 *  - a commit by the repository owner's method: no hook runs, no push, the
 *    branch and its upstream ref are left as they were;
 *  - `commitRepository: code` — every commit of the run goes to the code
 *    repository, never to the repository of the input's project;
 *  - a new run makes no plan commit (`C4s-Step: plan`).
 *
 * Real git over temporary repositories; the agent turn and the check runner
 * are stubs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OpenThreadAndRunTurnInput } from '../services/server-turn.js';
import { STEP_CLOSE, STEP_PLAN, TRAILER_STEP, TRAILER_WORKFLOW_RUN } from '../../shared/workflow-runs.js';
import type { ImplementationCheck } from '../../shared/implementations.js';
import type { CheckRunResult, RunCheckOptions } from './check-runner.js';
import type { WorkflowDeclaration, WorkflowRole } from './declaration.js';
import { startWorkflowRun, WorkflowLoopMemory, type WorkflowLoopDeps } from './loop.js';
import { PendingWorkflowResults } from './role-results.js';
import { readWorkflowRunFile } from './run-file.js';
import { resetLoopLocksForTests } from './run-state.js';
import type { WorkflowStartProject } from './start.js';
import { testWorkflowDescription, testWorkflowSource } from '../../../tests/helpers/workflow-source.js';

const RUNS_DIR = '.claude4spec/workflow-runs';
const RUN_ID = 'b'; // the input's file name (M66 1rjdg8u6)
const RUN_FILE = `${RUNS_DIR}/${RUN_ID}.json`;
const INPUT = { kind: 'brief', projectId: 'app-spec', path: 'b.md' };
const SAVE_PATH = 'rounds[0]/save';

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

/** A Codebase workflow: its commit repository is `code`. */
const DECL: WorkflowDeclaration = {
  workflow: { name: 'code-flow', input: { kind: 'brief', project: 'spec' }, commitRepository: 'code', runId: () => RUN_ID },
  startRefusals: [],
  roles: [role('builder', 'writing')],
  stepModel: { levels: ['step'], stepFields: [], planRules: [], validatePlan: () => [] },
  stepRun: { checksKey: null, stepAssessments: [], wholeAssessment: null, maxRoundsKey: 'demo.maxRounds', gatesKey: null },
  commitScope: { paths: { kind: 'whole-tree' }, dirtyAtStart: 'refuse', subject: () => 'step', beforeStepCommit: null },
  posture: [],
  waitingReasons: [],
  closing: { done: () => false, actions: [] },
  report: { kind: 'own', decisions: () => [], conflicts: () => [] },
  settingsFields: [],
};

const agent = (prompt: string) => ({ type: 'context-agent', contextType: 'chat', prompt, result: { type: 'object', properties: {} } });

/** One round: an agent, the checks, the commit node (`empty` leads on too), then the end. */
const ROUND = testWorkflowDescription(DECL, {
  entry: 'rounds',
  nodes: {
    rounds: {
      type: 'loop',
      max: 1,
      body: {
        entry: 'work',
        nodes: {
          work: agent('Work.'),
          verify: { type: 'checks', kind: 'check' },
          save: { type: 'commit', subject: `run ${RUN_ID}: Save the work` },
        },
        edges: [
          { from: 'work', port: 'next', to: 'verify' },
          { from: 'verify', port: 'pass', to: 'save' },
          { from: 'save', port: 'next', to: '@break' },
          { from: 'save', port: 'empty', to: '@break' },
        ],
      },
    },
    done: { type: 'end', reason: 'finished' },
  },
  edges: [{ from: 'rounds', port: 'next', to: 'done' }],
});

const LINT = { id: 'lint', kind: 'check', run: 'npm run lint', timeoutSeconds: 60 };

/** The code repository (the project's directory) and the repository of the input's project. */
let codeRepo: string;
let specRepo: string;
let scratch: string;
let turns: OpenThreadAndRunTurnInput[];

function gitAt(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}
const gitIn = (...args: string[]) => gitAt(codeRepo, ...args);

function initRepo(dir: string): void {
  gitAt(dir, 'init', '-q');
  gitAt(dir, 'config', 'user.email', 't@example.com');
  gitAt(dir, 'config', 'user.name', 'Test');
  gitAt(dir, 'config', 'commit.gpgsign', 'false');
}

function project(): WorkflowStartProject {
  const root = { id: 'workflow-runs', kind: 'workflow-runs', dir: RUNS_DIR };
  const roots = {
    byKind: (kind: string) => (kind === 'workflow-runs' ? [root] : []),
    list: () => [root],
  } as unknown as WorkflowStartProject['roots'];
  return {
    projectId: 'codebase-app',
    projectDir: codeRepo,
    roots,
    capabilities: { has: () => true },
    repoRootFor: (repository) => (repository === 'code' ? codeRepo : specRepo),
    readSetting: () => undefined,
    readCommands: () => [LINT],
    workflowSource: testWorkflowSource([DECL], { [DECL.workflow.name]: ROUND }),
  };
}

/** The deps: the agent turn runs `work` (its change) and submits `finished`; the check runner runs `check` and passes. */
function deps(work: () => void, check: () => void = () => {}): WorkflowLoopDeps {
  const results = new PendingWorkflowResults();
  return {
    registry: new Map([[DECL.workflow.name, DECL]]),
    results,
    memory: new WorkflowLoopMemory(),
    workflowThreads: { findByRunPath: () => null, create: () => 'wf-thread' },
    runTurn: async (input) => {
      turns.push(input);
      const pin = (input.thread as unknown as { workflowStepPin: { node: string; path: string } }).workflowStepPin;
      work();
      const threadId = `sub-${turns.length}`;
      results.submit(threadId, { node: pin.node, path: pin.path, status: 'finished', result: { status: 'finished' } });
      return { threadId, outcome: { status: 'completed' } };
    },
    runCheck: async (c: ImplementationCheck, _opts: RunCheckOptions): Promise<CheckRunResult> => {
      check();
      return { name: c.name, exitCode: 0, timedOut: false, output: '', truncated: false, durationMs: 1 };
    },
  };
}

const start = (d: WorkflowLoopDeps) => startWorkflowRun(project(), { kind: 'new', workflowProject: DECL.workflow.name, input: INPUT }, d);

/** Every commit of `repo` from HEAD down: its subject, body and trailer values. */
function commitsOf(repo: string): Array<{ sha: string; subject: string; body: string; run: string; step: string }> {
  const out = gitAt(
    repo,
    'log',
    '--format=%H%x1f%s%x1f%b%x1f%(trailers:key=C4s-Workflow-Run,valueonly,separator=)%x1f%(trailers:key=C4s-Step,valueonly,separator=)%x1e',
  );
  return out
    .split('\x1e')
    .map((r) => r.replace(/^\n/, ''))
    .filter((r) => r.trim() !== '')
    .map((r) => {
      const [sha, subject, body, run, step] = r.split('\x1f');
      return { sha: sha!, subject: subject!, body: body!, run: run!.trim(), step: step!.trim() };
    });
}

function filesOf(repo: string, sha: string): string[] {
  return gitAt(repo, 'show', '--name-only', '--format=', sha).split('\n').filter(Boolean).sort();
}

/** The agent's change: a file of the code project and one of another project of the same repository. */
function agentChanges(): void {
  fs.writeFileSync(path.join(codeRepo, 'a.ts'), 'export const a = 2;\n');
  fs.mkdirSync(path.join(codeRepo, 'other-project', 'patches'), { recursive: true });
  fs.writeFileSync(path.join(codeRepo, 'other-project', 'patches', 'p.md'), '# a patch\n');
}

beforeEach(() => {
  resetLoopLocksForTests();
  codeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-commit-node-'));
  specRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-commit-node-spec-'));
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-commit-node-scratch-'));
  fs.mkdirSync(path.join(codeRepo, RUNS_DIR), { recursive: true });
  initRepo(codeRepo);
  fs.writeFileSync(path.join(codeRepo, 'a.ts'), 'export const a = 1;\n');
  gitIn('add', 'a.ts');
  gitIn('commit', '-q', '-m', 'initial');
  initRepo(specRepo);
  fs.writeFileSync(path.join(specRepo, 'b.md'), '# brief\n');
  gitAt(specRepo, 'add', 'b.md');
  gitAt(specRepo, 'commit', '-q', '-m', 'spec initial');
  turns = [];
});

afterEach(() => {
  resetLoopLocksForTests();
  for (const d of [codeRepo, specRepo, scratch]) fs.rmSync(d, { recursive: true, force: true });
});

describe('the commit of a commit node (M66 g7e2ozoz)', () => {
  it('[ac:ac-commit-kroku-niesie-trailer-c4s-workf] [ac:ac-commit-kroku-niesie-trailer-c4s-step] carries `C4s-Workflow-Run` and `C4s-Step` with the instance path of the node; the subject rendered, the body with the checks', async () => {
    const started = await start(deps(agentChanges));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const node = commitsOf(codeRepo).find((c) => c.step === SAVE_PATH);
    expect(node).toBeDefined();
    expect(node!.run).toBe(RUN_ID);
    expect(node!.step).toBe(SAVE_PATH);
    // The subject is the rendered `subject`, never starting with `run <runId>: ` (M56 `cd3mxjn7`).
    expect(node!.subject).toBe('Save the work');
    expect(node!.body).toContain('Check lint (rounds[0]/verify): passed');
    // The close commit follows it.
    expect(commitsOf(codeRepo)[0]!.step).toBe(STEP_CLOSE);
  });

  it('[ac:ac-commit-kroku-niesie-plik-zmieniony-w] carries the file changed in another project of the same repository, and the run file', async () => {
    const started = await start(deps(agentChanges));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const node = commitsOf(codeRepo).find((c) => c.step === SAVE_PATH)!;
    expect(filesOf(codeRepo, node.sha)).toEqual(['a.ts', RUN_FILE, 'other-project/patches/p.md'].sort());
  });

  it('no file a context agent changed — no commit, the port `empty`; a check\'s trace alone does not count', async () => {
    const started = await start(
      deps(
        () => {},
        () => fs.writeFileSync(path.join(codeRepo, 'lint.cache'), 'trace\n'),
      ),
    );
    // The check's trace stays uncommitted: the run reaches its end and asks about it.
    await expect(started.run).resolves.toEqual({ state: 'waiting', reason: 'unclear-state' });
    expect(commitsOf(codeRepo).some((c) => c.step === SAVE_PATH)).toBe(false);
    const file = readWorkflowRunFile({ rootId: 'workflow-runs', dir: path.join(codeRepo, RUNS_DIR) }, RUN_ID)!;
    expect(file.nodes[SAVE_PATH]?.status).toBe('done');
    expect(file.waiting?.question).toContain('lint.cache');
  });

  it('[ac:ac-commit-kroku-nie-uruchamia-hooka-pre] runs no `pre-commit` hook — neither one kept in the working tree nor the repository\'s own', async () => {
    const marker = path.join(scratch, 'hook-ran');
    const hook = `#!/bin/sh\necho ran >> "${marker}"\nexit 1\n`;
    fs.mkdirSync(path.join(codeRepo, '.githooks'), { recursive: true });
    fs.writeFileSync(path.join(codeRepo, '.githooks', 'pre-commit'), hook, { mode: 0o755 });
    gitIn('add', '.githooks');
    gitIn('commit', '-q', '--no-verify', '-m', 'hooks');
    gitIn('config', 'core.hooksPath', '.githooks');
    fs.writeFileSync(path.join(codeRepo, '.git', 'hooks', 'pre-commit'), hook, { mode: 0o755 });

    const started = await start(deps(agentChanges));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(commitsOf(codeRepo).some((c) => c.step === SAVE_PATH)).toBe(true);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('[ac:ac-commit-kroku-nie-zmienia-refa-biezace] leaves the upstream ref of the current branch as it was: no push, no checkout', async () => {
    const bare = path.join(scratch, 'origin.git');
    execFileSync('git', ['init', '-q', '--bare', bare]);
    const branch = gitIn('symbolic-ref', '--short', 'HEAD').trim();
    gitIn('remote', 'add', 'origin', bare);
    gitIn('push', '-q', '-u', 'origin', branch);
    const upstream = gitAt(bare, 'rev-parse', `refs/heads/${branch}`).trim();

    const started = await start(deps(agentChanges));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    expect(commitsOf(codeRepo).some((c) => c.step === SAVE_PATH)).toBe(true);
    expect(gitAt(bare, 'rev-parse', `refs/heads/${branch}`).trim()).toBe(upstream);
    expect(gitIn('rev-parse', `refs/remotes/origin/${branch}`).trim()).toBe(upstream);
    expect(gitIn('symbolic-ref', '--short', 'HEAD').trim()).toBe(branch);
  });
});

describe('the repository of the run\'s commits (M66 g7e2ozoz)', () => {
  it('[ac:ac-commity-przebiegu-z-repozytorium-comm] with `commitRepository: code` every commit of the run goes to the code repository, none to the input project\'s', async () => {
    const specHead = gitAt(specRepo, 'rev-parse', 'HEAD').trim();
    const started = await start(deps(agentChanges));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const steps = commitsOf(codeRepo)
      .filter((c) => c.run === RUN_ID)
      .map((c) => c.step);
    expect(steps).toEqual([STEP_CLOSE, SAVE_PATH]);
    expect(gitAt(specRepo, 'rev-parse', 'HEAD').trim()).toBe(specHead);
    expect(commitsOf(specRepo).some((c) => c.run === RUN_ID)).toBe(false);
  });

  it('[ac:ac-commit-planu-krokow-niesie-trailer-c4] a new run makes no commit with `C4s-Step: plan`', async () => {
    const started = await start(deps(agentChanges));
    await expect(started.run).resolves.toEqual({ state: 'done' });
    const ofRun = commitsOf(codeRepo).filter((c) => c.run === RUN_ID);
    expect(ofRun.length).toBeGreaterThan(0);
    expect(ofRun.some((c) => c.step === STEP_PLAN)).toBe(false);
  });
});
